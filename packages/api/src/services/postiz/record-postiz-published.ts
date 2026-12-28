/**
 * A Postiz "post published" webhook → the matching Synap `post` moves to
 * Published, carrying its URL and time (Content OS, plan D12).
 *
 * THE PAYLOAD (upstream gitroomhq/postiz-app, read at e7ceab7): the orchestrator
 * calls `sendWebhooks(postsResults[0].postId, orgId, integrationId)` ONLY after
 * a successful publish (`post.workflow.v1.1.2.ts`), which POSTs
 * `JSON.stringify(post)` with no signature header (`post.activity.ts:509-552`),
 * where `post` is a `findMany` — an ARRAY — of
 * `{ id, content, publishDate, releaseURL, state, integration: { id, name,
 * providerIdentifier, picture, type } }` (`posts.repository.ts:1154-1197`).
 * `id` is the Postiz post id, the same `postId` `POST /public/v1/posts`
 * returns (`posts.service.ts` createPost), which a scheduled Synap post holds as
 * `postiz-post-id`. Postiz never sends a webhook for a FAILED publish, so this
 * door only ever records success.
 *
 * WHY A HANDLER, NOT AN AUTOMATION: the move is a FACT a verified external
 * system reports (the path token authenticated it), not a decision. An
 * automation acts as an agent, and an agent's move into a `done` option
 * proposes by default — every published post would wait for a person to
 * confirm what already happened. Server code moving on a verified signal is
 * the `system` actor (`moveStatus`), the same one the Cal.com cancel uses.
 *
 * IDEMPOTENT by state: a re-delivery finds the same values and the status
 * already Published — nothing is written and `moveStatus` answers `unchanged`.
 * The facts owe their `entity.update` in the transaction that writes them, so
 * a try that ended half way is finished by the next one, each fact once.
 */
import { z } from "zod";
import {
  db,
  and,
  eq,
  isNull,
  drizzleSql,
  entities,
  profileSlugScopeCondition,
} from "@synap/database";
import { dispatchOwed, oweEvent } from "@synap/events";
import { entityWriteVisibleWhere } from "../../routers/entities/helpers.js";
import { resolveFacetVisibilityScope } from "../../utils/workspace-membership.js";
import {
  changedKeysOf,
  changedPropertiesData,
} from "../entities/entity-fact.js";
import { moveStatus } from "../lifecycle/move-status.js";

/** The Content OS contract (content-os.yaml `post`). */
export const POSTIZ_POST_ID_PROPERTY = "postiz-post-id";
const POST_KIND = "post";
const PUBLISHED_STATUS = "Published";

const postizWebhookPost = z
  .object({
    id: z.string().min(1),
    releaseURL: z.string().nullish(),
    publishDate: z.string().nullish(),
    state: z.string().nullish(),
    integration: z
      .object({ providerIdentifier: z.string().nullish() })
      .passthrough()
      .nullish(),
  })
  .passthrough();

/** One webhook carries the published post(s) of ONE integration — never many. */
export const postizWebhookPayload = z.array(postizWebhookPost).max(50);
export type PostizWebhookPayload = z.infer<typeof postizWebhookPayload>;

export interface PostizPublishedResult {
  /** Synap posts whose facts or status changed. */
  updated: number;
  /** Payload posts no Synap post (visible to the owner) carries. */
  unmatched: number;
  /** Why the status door will never take a move (another try changes nothing). */
  refused: string[];
}

export async function recordPostizPublished(args: {
  payload: PostizWebhookPayload;
  /** The Postiz tool's owner — the floor every lookup is made under. */
  ownerUserId: string;
  /** Optional narrow configured on the webhook. */
  workspaceId: string | null;
}): Promise<PostizPublishedResult> {
  let updated = 0;
  let unmatched = 0;
  const refused: string[] = [];
  const isPost = await profileSlugScopeCondition(
    db,
    POST_KIND,
    await resolveFacetVisibilityScope(args.ownerUserId, undefined)
  );
  for (const item of args.payload) {
    if (item.state && item.state !== "PUBLISHED") continue;
    const posts = await db
      .select({
        id: entities.id,
        workspaceId: entities.workspaceId,
      })
      .from(entities)
      .where(
        and(
          isPost,
          isNull(entities.deletedAt),
          drizzleSql`${entities.properties}->>${POSTIZ_POST_ID_PROPERTY} = ${item.id}`,
          entityWriteVisibleWhere(args.ownerUserId),
          args.workspaceId
            ? eq(entities.workspaceId, args.workspaceId)
            : undefined
        )
      );
    if (posts.length === 0) {
      unmatched += 1;
      continue;
    }

    const facts: Record<string, unknown> = {
      "publish-outcome": "succeeded",
      "publish-error": null,
      ...(item.releaseURL ? { "post-url": item.releaseURL } : {}),
      // Postiz's own record of when it went out: stable across re-deliveries.
      ...(item.publishDate ? { "published-at": item.publishDate } : {}),
    };
    for (const post of posts) {
      const owed = await db.transaction(async (tx) => {
        const [current] = await tx
          .select({ type: entities.type, properties: entities.properties })
          .from(entities)
          .where(eq(entities.id, post.id))
          .for("update");
        const before = (current?.properties ?? {}) as Record<string, unknown>;
        const patch = changedKeysOf(before, facts);
        if (!current || Object.keys(patch).length === 0) return null;
        await tx
          .update(entities)
          .set({
            properties: drizzleSql`COALESCE(${entities.properties}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb`,
            updatedAt: new Date(),
          })
          .where(eq(entities.id, post.id));
        return oweEvent(tx, {
          subjectType: "entity",
          action: "update",
          subjectId: post.id,
          userId: args.ownerUserId,
          workspaceId: post.workspaceId,
          source: "system",
          data: {
            ...changedPropertiesData(before, patch),
            profileSlug: current.type,
          },
          delivery: "full",
        });
      });
      if (owed) await dispatchOwed(owed);
      let changed = owed !== null;
      const moved = await moveStatus({
        entityId: post.id,
        to: PUBLISHED_STATUS,
        actor: { kind: "system", userId: args.ownerUserId },
        reason: `Published on ${item.integration?.providerIdentifier ?? "a social network"} (Postiz)`,
        workspaceId: post.workspaceId,
      });
      if (moved.status === "moved") changed = true;
      else if (moved.status === "conflict") {
        throw new Error("the post's status moved meanwhile");
      } else if (moved.status === "refused" || moved.status === "denied") {
        refused.push(moved.reason);
      }
      if (changed) updated += 1;
    }
  }
  return { updated, unmatched, refused };
}
