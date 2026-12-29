/**
 * LINK TWO KINDS through a relation definition — the act behind
 * `profileRelations.link`, shared by that door and by the cleanup pack's
 * `propose_reaction` item (which declares a reaction on an existing link, as
 * the person who approved it).
 *
 * The rules are the door's: the reactions a link declares
 * (`metadata.reactions`) must read (`readRelationReactions`), both kinds must
 * be visible to the caller in `workspaceId`, the caller must hold the write
 * on the SOURCE kind's schema (`assertProfileSchemaWrite`: a new link is
 * additive, re-linking an existing triple rewrites it and needs the editor
 * level), a change to its reactions needs the editor level on each PARENT
 * kind's schema (`assertRelationReactionsWrite`: a roll-up moves that kind's
 * records), and the relation definition must exist there. The link is upserted,
 * audited, and the compiled reaction rules reconverge off the request path.
 */

import {
  getDb,
  ProfileRelationRepository,
  ProfileResolutionService,
  RelationDefRepository,
} from "@synap/database";
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import { readRelationReactions } from "@synap-core/types/relations";
import { auditLog } from "../../utils/audit-log.js";
import {
  assertProfileSchemaWrite,
  assertRelationReactionsWrite,
} from "../../utils/profile-schema-write-access.js";

const logger = createLogger({ module: "link-profile-relation" });

/** The reactions compile pass, off the request path (never throws). */
async function reconvergeReactionRules(): Promise<void> {
  const { convergeReactionRulesSafely } =
    await import("../reactions/reaction-rules-compile.js");
  await convergeReactionRulesSafely();
}

export interface LinkProfileRelationInput {
  /** The person linking. */
  userId: string;
  /** The space they act in; null = no space lens. */
  workspaceId: string | null;
  sourceProfileId: string;
  targetProfileId: string;
  relationDefId: string;
  /** Omitted: a new link gets 0, a re-link keeps its order. */
  displayOrder?: number;
  metadata?: Record<string, unknown>;
  /** Extra fields for the audit entry (where the change came from). */
  auditData?: Record<string, unknown>;
}

export async function linkProfileRelation(input: LinkProfileRelationInput) {
  // The reactions a link declares (`metadata.reactions`) are a closed
  // union: one that does not read is refused, never stored as a rule
  // that silently never fires.
  const declared = readRelationReactions(input.metadata);
  if (declared.errors.length > 0) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: declared.errors.join(" "),
    });
  }
  const db = await getDb();
  const resolutionService = new ProfileResolutionService(db);
  const relDefRepo = new RelationDefRepository(db);
  const profileRelRepo = new ProfileRelationRepository(db);

  // Verify both profiles are accessible in this workspace
  const [sourceProfile, targetProfile] = await Promise.all([
    resolutionService.resolveProfile(
      input.sourceProfileId,
      input.userId,
      input.workspaceId
    ),
    resolutionService.resolveProfile(
      input.targetProfileId,
      input.userId,
      input.workspaceId
    ),
  ]);

  if (!sourceProfile) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Source profile not found: ${input.sourceProfileId}`,
    });
  }
  if (!targetProfile) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Target profile not found: ${input.targetProfileId}`,
    });
  }

  // Ownership gate on the SOURCE profile — the relation lists on its schema.
  // A new link is additive; re-linking an existing triple rewrites its
  // order/metadata (the repository upserts), so that needs the owner.
  const existingRelations = await profileRelRepo.getByProfile(sourceProfile.id);
  const existing = existingRelations.find(
    (r) =>
      r.sourceProfileId === input.sourceProfileId &&
      r.targetProfileId === input.targetProfileId &&
      r.relationDefId === input.relationDefId
  );
  const alreadyLinked = existing !== undefined;
  await assertProfileSchemaWrite(db, input.userId, sourceProfile, {
    level: alreadyLinked ? "editor" : "additive",
    actingWorkspaceId: input.workspaceId,
  });
  // The reactions it declares move records of the parent kind: a write that
  // changes them needs the editor level on that kind's schema too, for the
  // rules it had and the rules it will have (`metadata` omitted keeps them).
  if (input.metadata !== undefined) {
    const before = readRelationReactions(existing?.metadata).declarations;
    if (JSON.stringify(before) !== JSON.stringify(declared.declarations)) {
      await assertRelationReactionsWrite(
        db,
        input.userId,
        { source: sourceProfile, target: targetProfile },
        [...before, ...declared.declarations],
        input.workspaceId
      );
    }
  }

  // Verify relation definition exists in this workspace
  const relDef = await relDefRepo.getById(
    input.relationDefId,
    input.workspaceId ?? undefined
  );
  if (!relDef) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Relation definition not found: ${input.relationDefId}`,
    });
  }

  const link = await profileRelRepo.link({
    sourceProfileId: input.sourceProfileId,
    targetProfileId: input.targetProfileId,
    relationDefId: input.relationDefId,
    displayOrder: input.displayOrder,
    metadata: input.metadata,
  });

  auditLog({
    subjectType: "profile_relation",
    action: "create",
    phase: "completed",
    subjectId: `${input.sourceProfileId}:${input.targetProfileId}:${input.relationDefId}`,
    userId: input.userId,
    workspaceId: input.workspaceId ?? undefined,
    data: {
      sourceProfileId: input.sourceProfileId,
      targetProfileId: input.targetProfileId,
      relationDefId: input.relationDefId,
      ...(input.auditData ?? {}),
    },
  });

  logger.info(
    {
      sourceProfileId: input.sourceProfileId,
      targetProfileId: input.targetProfileId,
      relationDefId: input.relationDefId,
      userId: input.userId,
    },
    "Profile relation linked"
  );
  if (declared.declarations.length > 0 || alreadyLinked) {
    // Its rules follow its declaration (created, updated or retired).
    void reconvergeReactionRules().catch(() => undefined);
  }

  return { link, alreadyLinked };
}
