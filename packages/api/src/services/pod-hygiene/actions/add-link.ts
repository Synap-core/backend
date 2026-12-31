/**
 * `add_link` (cleanup pack v3, decision D2): ONE entity relation
 * `params.relationType` from the subject to `params.targetId`, through the
 * relations door (`relations.create`, governed and idempotent) as the person
 * approving. Session links are out of v1.
 *
 *   inspect  both records live and changeable by the person, not the same
 *            record; the link type is one this pod defines (a relation def,
 *            never a system or exposure edge) and no template declares it
 *            between other kinds than these (the door's own
 *            `undeclaredLinkWarning`); the link does not exist yet.
 *   apply    creates it; the created relation's id is the `materialized`.
 *   revert   `relations.delete` of exactly that relation, refused when it
 *            no longer exists.
 */

import { TRPCError } from "@trpc/server";
import {
  db,
  and,
  eq,
  inArray,
  or,
  drizzleSql,
  entities,
  relations,
  RelationDefRepository,
  liveRelationWhere,
} from "@synap/database";
import { normaliseDependencyRelation } from "@synap-core/types/connections";
import type { Context } from "../../../context.js";
import { isBuiltinRelationType } from "../../../utils/relation-types.js";
import { assertWorkspaceWrite } from "../../../utils/workspace-write-access.js";
import { undeclaredLinkWarning } from "../../links/required-links.js";
import { registerCleanupAction } from "./registry.js";

const iso = (value: Date | string): string => new Date(value).toISOString();
const UNTITLED = "Untitled";

/** What the undo needs: the one relation the apply created. */
export interface AddLinkMaterialized {
  relationId: string;
}

async function canWrite(
  userId: string,
  row: { workspaceId: string | null; ownerId: string }
): Promise<boolean> {
  try {
    await assertWorkspaceWrite(db, userId, row);
    return true;
  } catch (err) {
    if (err instanceof TRPCError && err.code === "FORBIDDEN") return false;
    throw err;
  }
}

/** The tRPC caller of the relations door, as `userId` (loaded late: no import cycle). */
async function relationsDoor(userId: string) {
  const { relationsRouter } = await import("../../../routers/relations.js");
  return relationsRouter.createCaller({
    db,
    authenticated: true as const,
    userId,
  } as unknown as Context);
}

registerCleanupAction<"add_link">({
  action: "add_link",

  async inspect({ ownerUserId, subjectId, params }) {
    const relationType = params?.relationType;
    const targetId = params?.targetId;
    if (typeof relationType !== "string" || relationType === "") {
      return { ok: false, reason: "Name the kind of link" };
    }
    if (typeof targetId !== "string" || targetId === "") {
      return { ok: false, reason: "Name the record it links to" };
    }
    if (targetId === subjectId) {
      return { ok: false, reason: "A record cannot link to itself" };
    }
    const rows = await db
      .select({
        id: entities.id,
        title: entities.title,
        userId: entities.userId,
        workspaceId: entities.workspaceId,
        createdAt: entities.createdAt,
        updatedAt: entities.updatedAt,
        deletedAt: entities.deletedAt,
      })
      .from(entities)
      .where(inArray(entities.id, [subjectId, targetId]));
    const source = rows.find((r) => r.id === subjectId);
    const target = rows.find((r) => r.id === targetId);
    if (!source || source.deletedAt) {
      return { ok: false, reason: "No such live record" };
    }
    if (!target || target.deletedAt) {
      return { ok: false, reason: "The record it links to is gone" };
    }
    for (const r of [source, target]) {
      if (
        !(await canWrite(ownerUserId, {
          workspaceId: r.workspaceId ?? null,
          ownerId: r.userId,
        }))
      ) {
        return { ok: false, reason: "This person cannot change these records" };
      }
    }
    // Only a link this pod defines: never a system or exposure edge, nor a
    // dependency (the door stores that as a `blocked_by` link, not a relation).
    if (
      isBuiltinRelationType(relationType) ||
      normaliseDependencyRelation(relationType, subjectId, targetId)
    ) {
      return { ok: false, reason: "Not a kind of link this pod defines" };
    }
    const lens = source.workspaceId ?? target.workspaceId ?? null;
    const def = await new RelationDefRepository(db as never).getBySlug(
      relationType,
      lens
    );
    if (!def) return { ok: false, reason: "No such kind of link" };
    const undeclared = await undeclaredLinkWarning({
      type: relationType,
      sourceEntityId: subjectId,
      targetEntityId: targetId,
      database: db,
    });
    if (undeclared) {
      return { ok: false, reason: "Its template links these kinds otherwise" };
    }
    const forward = and(
      eq(relations.sourceEntityId, subjectId),
      eq(relations.targetEntityId, targetId)
    );
    const backward = and(
      eq(relations.sourceEntityId, targetId),
      eq(relations.targetEntityId, subjectId)
    );
    const [existing] = await db
      .select({ id: relations.id })
      .from(relations)
      .where(
        and(
          eq(relations.type, relationType),
          def.isDirectional ? forward : or(forward, backward),
          liveRelationWhere()
        )
      )
      .limit(1);
    if (existing) return { ok: false, reason: "Already linked" };

    const [{ n: linksOfType } = { n: 0 }] = await db
      .select({ n: drizzleSql<number>`count(*)::int` })
      .from(relations)
      .where(
        and(
          eq(relations.type, relationType),
          eq(relations.sourceEntityId, subjectId),
          liveRelationWhere()
        )
      );
    return {
      ok: true,
      subjectName: source.title?.trim() || UNTITLED,
      evidence: {
        createdAt: iso(source.createdAt),
        lastActivityAt: iso(source.updatedAt),
        facts: [
          { key: "linksOfThisKind", value: Number(linksOfType) },
          {
            key: "sameSpace",
            value:
              (source.workspaceId ?? null) === (target.workspaceId ?? null)
                ? 1
                : 0,
          },
        ],
      },
      snapshot: {
        updatedAt: iso(source.updatedAt),
        fingerprint: `target@${iso(target.updatedAt)}`,
      },
      params: {
        relationType,
        targetId,
        targetName: target.title?.trim() || UNTITLED,
      },
    };
  },

  async apply(item, ctx) {
    const door = await relationsDoor(ctx.approverUserId);
    const result = (await door.create({
      sourceEntityId: item.subject.id,
      targetEntityId: item.params.targetId,
      type: item.params.relationType,
    })) as unknown as { status: string; id?: string };
    if (result.status === "proposed") {
      throw new Error("The link went to review instead of applying");
    }
    // `exists`: someone linked them since inspect; that edge is not ours to undo.
    if (result.status === "exists") throw new Error("Already linked");
    if (typeof result.id !== "string") {
      throw new Error("The relations door returned no link");
    }
    const materialized: AddLinkMaterialized = { relationId: result.id };
    return { materialized };
  },

  async revert(_item, materialized, ctx) {
    const relationId = (materialized as Partial<AddLinkMaterialized> | null)
      ?.relationId;
    if (typeof relationId !== "string") {
      throw new Error("Nothing was recorded to undo this link");
    }
    const [row] = await db
      .select({ id: relations.id })
      .from(relations)
      .where(eq(relations.id, relationId));
    if (!row) throw new Error("That link no longer exists");
    const door = await relationsDoor(ctx.approverUserId);
    const result = await door.delete({ id: relationId });
    if (result.status !== "deleted") {
      throw new Error("The unlink went to review instead of applying");
    }
  },
});
