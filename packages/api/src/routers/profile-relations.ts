/**
 * Profile Relations Router - Profile-to-Profile Linking API
 *
 * Handles linking profiles to each other via relation definitions.
 * Defines which entity types can connect (e.g., contact → company via "works_at").
 */

import { z } from "zod";
import { router, workspaceProcedure } from "../trpc.js";
import {
  getDb,
  ProfileRelationRepository,
  ProfileRepository,
  ProfileResolutionService,
} from "@synap/database";
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import { readRelationReactions } from "@synap-core/types/relations";
import { auditLog } from "../utils/audit-log.js";
import {
  assertProfileSchemaWrite,
  assertRelationReactionsWrite,
} from "../utils/profile-schema-write-access.js";
import { linkProfileRelation } from "../services/profiles/link-profile-relation.js";

const logger = createLogger({ module: "profile-relations-router" });

/** The reactions compile pass, off the request path (never throws). */
async function reconvergeReactionRules(): Promise<void> {
  const { convergeReactionRulesSafely } =
    await import("../services/reactions/reaction-rules-compile.js");
  await convergeReactionRulesSafely();
}

export const profileRelationsRouter = router({
  /**
   * List all profile relations for profiles accessible in this workspace.
   * Used by the data structure viewer.
   */
  list: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    const profileRepo = new ProfileRepository(db);
    const profileRelRepo = new ProfileRelationRepository(db);

    const accessibleProfiles = await profileRepo.getAccessibleProfiles(
      ctx.userId,
      ctx.workspaceId
    );
    const profileIds = accessibleProfiles.map((p) => p.id);
    const relations = await profileRelRepo.listForProfiles(profileIds);

    return { relations };
  }),

  /**
   * Link two profiles via a relation definition
   */
  link: workspaceProcedure
    .input(
      z.object({
        sourceProfileId: z.string().uuid(),
        targetProfileId: z.string().uuid(),
        relationDefId: z.string().uuid(),
        displayOrder: z.number().int().default(0),
        metadata: z.record(z.string(), z.unknown()).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const { link } = await linkProfileRelation({
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
        sourceProfileId: input.sourceProfileId,
        targetProfileId: input.targetProfileId,
        relationDefId: input.relationDefId,
        displayOrder: input.displayOrder,
        metadata: input.metadata,
      });
      return { link };
    }),

  /**
   * Unlink two profiles (owner/admin only)
   */
  unlink: workspaceProcedure
    .input(
      z.object({
        sourceProfileId: z.string().uuid(),
        targetProfileId: z.string().uuid(),
        relationDefId: z.string().uuid(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      const resolutionService = new ProfileResolutionService(db);
      const sourceProfile = await resolutionService.resolveProfile(
        input.sourceProfileId,
        ctx.userId,
        ctx.workspaceId
      );
      if (!sourceProfile) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Source profile not found: ${input.sourceProfileId}`,
        });
      }
      // Owners/admins of the SOURCE profile's workspace — not of the request's.
      await assertProfileSchemaWrite(db, ctx.userId, sourceProfile, {
        level: "admin",
        actingWorkspaceId: ctx.workspaceId,
      });

      const profileRelRepo = new ProfileRelationRepository(db);
      // A roll-up the link declares moves records of its PARENT kind: taking
      // it away with the link is a change to that kind's rules, so it asks
      // what declaring it asks (`assertRelationReactionsWrite`).
      const existing = (
        await profileRelRepo.getByProfile(sourceProfile.id)
      ).find(
        (r) =>
          r.sourceProfileId === input.sourceProfileId &&
          r.targetProfileId === input.targetProfileId &&
          r.relationDefId === input.relationDefId
      );
      const declared = readRelationReactions(existing?.metadata).declarations;
      if (declared.length > 0) {
        const targetProfile = await resolutionService.resolveProfile(
          input.targetProfileId,
          ctx.userId,
          ctx.workspaceId
        );
        if (!targetProfile) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Target profile not found: ${input.targetProfileId}`,
          });
        }
        await assertRelationReactionsWrite(
          db,
          ctx.userId,
          { source: sourceProfile, target: targetProfile },
          declared,
          ctx.workspaceId
        );
      }
      await profileRelRepo.unlink(
        input.sourceProfileId,
        input.targetProfileId,
        input.relationDefId
      );

      auditLog({
        subjectType: "profile_relation",
        action: "delete",
        phase: "completed",
        subjectId: `${input.sourceProfileId}:${input.targetProfileId}:${input.relationDefId}`,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
        data: {
          sourceProfileId: input.sourceProfileId,
          targetProfileId: input.targetProfileId,
          relationDefId: input.relationDefId,
        },
      });

      logger.info(
        {
          sourceProfileId: input.sourceProfileId,
          targetProfileId: input.targetProfileId,
          relationDefId: input.relationDefId,
          userId: ctx.userId,
        },
        "Profile relation unlinked"
      );
      // A roll-up it declared is retired with it.
      void reconvergeReactionRules().catch(() => undefined);

      return { success: true };
    }),

  /**
   * Get all profile relations for a specific profile
   */
  getByProfile: workspaceProcedure
    .input(z.object({ profileId: z.string().uuid() }))
    .query(async ({ input, ctx }) => {
      const db = await getDb();
      const resolutionService = new ProfileResolutionService(db);

      const profile = await resolutionService.resolveProfile(
        input.profileId,
        ctx.userId,
        ctx.workspaceId
      );

      if (!profile) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Profile not found: ${input.profileId}`,
        });
      }

      const profileRelRepo = new ProfileRelationRepository(db);
      const relations = await profileRelRepo.getByProfile(input.profileId);

      return { relations };
    }),
});
