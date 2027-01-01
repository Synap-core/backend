/**
 * A record's PUBLIC COPY, as the Share popover's Public section reads it
 * (`shares.publicCopy`): may this person publish a copy, is one live now,
 * and since when. Everything is derived from the share doors' own rules,
 * never a second one:
 *
 *   - may publish: {@link planPublish} itself (a refusal of its gate is
 *     `refused`; its policy refusal, told apart by its cause
 *     {@link PublishPolicyDenied}, is `policy_denies`);
 *   - live: {@link isPublicationLive} on the record's STANDALONE public row
 *     (the row `applyPublish` writes and `revokePublication` kills; a site
 *     member row is the site's business);
 *   - may allow public copies in the space: the space's owner, signed in
 *     ({@link ownsWorkspace} + {@link isHumanSession}: what `shares.setPolicy`
 *     itself requires), so a surface never offers a button the pod refuses;
 *   - public pages on: {@link publicDoorsOpenFor}, what the public read
 *     itself checks before it serves a live copy.
 *
 * A document resolves like a publish does (to its owning entity; an HTML page
 * to itself), so an HTML page's own publication is found too. A copy published
 * before the policy was tightened stays live (tightening never retracts), so
 * `policy_denies` still reports it. A refusal reports no publication: the same
 * write floor as `listShares`, after the same attribution floor as
 * `publishResource`; it says why (`refusal`). A failed read throws, never a
 * calm answer.
 *
 * Never a token, its hash, a snapshot value or the share's id.
 */

import { getDb, and, eq, isNull, desc } from "@synap/database";
import { TRPCError } from "@trpc/server";
import { resourceShares, users, workspaces } from "@synap/database/schema";
import {
  planPublish,
  PublishPolicyDenied,
  PublishRecordRefused,
  type PublishRequest,
} from "./publish-service.js";
import {
  attributedShareCaller,
  isHumanSession,
  isShareRefusal,
  ownsWorkspace,
  type ShareActor,
} from "./share-service.js";
import { isPublicationLive } from "./publication-live.js";
import {
  publishPinId,
  publishedTextState,
  type PublishedTextState,
} from "./published-text.js";
import { publicDoorsOpenFor } from "./public-doors-switch.js";

export const PUBLIC_COPY_AVAILABILITY = [
  "allowed",
  "policy_denies",
  "refused",
] as const;
export type PublicCopyAvailability = (typeof PUBLIC_COPY_AVAILABILITY)[number];

/**
 * Why a copy is `refused`, so a surface says which and its one next step:
 * the record is gone (`not_found`), a document no entity owns (`no_owner`),
 * a pod-wide record no space's policy covers (`pod_wide`), or this caller may
 * not publish it (`not_allowed`: no write right, or a key the share doors
 * refuse).
 */
export const PUBLIC_COPY_REFUSALS = [
  "not_found",
  "no_owner",
  "pod_wide",
  "not_allowed",
] as const;
export type PublicCopyRefusal = (typeof PUBLIC_COPY_REFUSALS)[number];

export interface PublicCopyStatus {
  /** May this person publish (or update) a copy of the record now? */
  availability: PublicCopyAvailability;
  /** `refused` only: why. Null for every other availability. */
  refusal: PublicCopyRefusal | null;
  /** The space whose policy decides; null when refused. */
  workspaceId: string | null;
  /**
   * `policy_denies` only: may this person allow public copies in that space
   * (its owner, signed in)? False for every other availability.
   */
  canAllowInSpace: boolean;
  /** `allowed`: may this person turn public copies off again in that space? */
  canTurnOffInSpace: boolean;
  /** `policy_denies` for anybody else: the owner's name, who can allow them. */
  askWho: string | null;
  /**
   * Do this space's public pages answer at all? A live copy in a space whose
   * public pages are off reads as "unavailable" to everyone. Null when
   * refused.
   */
  publicPagesOn: boolean | null;
  /** The record's standalone publication, or null (none, or refused). */
  publication: {
    /** Served on the public web right now (the one derivation). */
    live: boolean;
    /** When the copy now served was taken. */
    publishedAt: Date | null;
    /** False after an agent's approved publish, until the owner mints the link. */
    hasToken: boolean;
    /** It shows an older version than an update would publish now. */
    behind: boolean;
    /**
     * A live copy of a text: how what it shows stands against what an update
     * would show ({@link publishedTextState}). Null for anything else.
     */
    text: PublishedTextState | null;
  } | null;
}

const refused = (refusal: PublicCopyRefusal): PublicCopyStatus => ({
  availability: "refused",
  refusal,
  workspaceId: null,
  canAllowInSpace: false,
  canTurnOffInSpace: false,
  askWho: null,
  publicPagesOn: null,
  publication: null,
});

/**
 * The name of the space's owner, for somebody who works in that space. Null
 * when the person it is named after no longer owns it (the one owner rule).
 */
async function spaceOwnerName(
  database: Awaited<ReturnType<typeof getDb>>,
  workspaceId: string
): Promise<string | null> {
  const [space] = await database
    .select({ ownerId: workspaces.ownerId })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  if (!space || !(await ownsWorkspace(database, space.ownerId, workspaceId))) {
    return null;
  }
  const [owner] = await database
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, space.ownerId))
    .limit(1);
  return owner?.name?.trim() || null;
}

export async function publicCopyStatus(
  actor: ShareActor,
  req: PublishRequest
): Promise<PublicCopyStatus> {
  // The attribution floor `publishResource` runs first: a key the share
  // doors refuse reads `refused`, so the status and the publish agree.
  try {
    attributedShareCaller(actor, "Publishing needs an attributed caller.");
  } catch (err) {
    if (isShareRefusal(err)) return refused("not_allowed");
    throw err;
  }
  const database = await getDb();
  let availability: PublicCopyAvailability;
  let record: PublishPolicyDenied["record"];
  try {
    const plan = await planPublish(database, actor.userId, req);
    availability = "allowed";
    record = {
      resourceType: plan.resourceType,
      resourceId: plan.resourceId,
      workspaceId: plan.workspaceId,
      documentId: plan.documentId,
    };
  } catch (err) {
    if (!isShareRefusal(err)) throw err;
    const denied =
      err instanceof TRPCError && err.cause instanceof PublishPolicyDenied
        ? err.cause
        : null;
    if (!denied) {
      return refused(
        err instanceof TRPCError && err.cause instanceof PublishRecordRefused
          ? err.cause.reason
          : "not_allowed"
      );
    }
    availability = "policy_denies";
    record = denied.record;
  }

  const [rows, publicPagesOn, owns, pinNow] = await Promise.all([
    database
      .select({
        audience: resourceShares.audience,
        resourceType: resourceShares.resourceType,
        state: resourceShares.state,
        revokedAt: resourceShares.revokedAt,
        expiresAt: resourceShares.expiresAt,
        publishedAt: resourceShares.publishedAt,
        tokenHash: resourceShares.tokenHash,
        siteShareId: resourceShares.siteShareId,
        pin: resourceShares.publishedDocumentVersionId,
      })
      .from(resourceShares)
      .where(
        and(
          eq(resourceShares.resourceType, record.resourceType),
          eq(resourceShares.resourceId, record.resourceId),
          eq(resourceShares.audience, "public"),
          isNull(resourceShares.revokedAt),
          // The STANDALONE publication only (what `applyPublish` reuses).
          isNull(resourceShares.siteShareId)
        )
      )
      .orderBy(desc(resourceShares.createdAt))
      .limit(1),
    publicDoorsOpenFor(record.workspaceId),
    isHumanSession(actor)
      ? ownsWorkspace(database, actor.userId, record.workspaceId)
      : Promise.resolve(false),
    publishPinId(database, record.documentId),
  ]);

  const askWho =
    availability === "policy_denies" && !owns
      ? await spaceOwnerName(database, record.workspaceId)
      : null;
  const row = rows[0];
  const live =
    !!row && isPublicationLive({ ...row, hasToken: !!row.tokenHash });
  // A web page published as itself says it before it is sent (`pageSending`).
  const text =
    live && record.resourceType === "entity"
      ? await publishedTextState(
          database,
          actor.userId,
          record.documentId,
          row.pin
        )
      : null;
  return {
    availability,
    refusal: null,
    workspaceId: record.workspaceId,
    canAllowInSpace: availability === "policy_denies" && owns,
    canTurnOffInSpace: availability === "allowed" && owns,
    askWho,
    publicPagesOn,
    publication: row
      ? {
          live,
          publishedAt: row.publishedAt,
          hasToken: !!row.tokenHash,
          // The texts themselves, once both were read: a version may have been
          // cut with nothing changed, or a change not be in one yet.
          behind:
            text !== null && text !== "unread"
              ? text === "changed"
              : pinNow !== null && row.pin !== pinNow,
          text,
        }
      : null,
  };
}
