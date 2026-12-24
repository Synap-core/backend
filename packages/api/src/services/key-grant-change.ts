/**
 * Replace what a LIVE key may touch — the ONE writer behind `apiKeys.setGrants`
 * (the key's page) and `access.change` (the "What it can do" dialog, Access in
 * pod admin P1). Moved out of the router unchanged so both doors run the same
 * rules:
 *
 *  - who: the key's holder, the person an agent-held key acts for, or a pod
 *    admin (owner or admin of the pod) for any key on the pod (founder
 *    decision 2 of 29 Nov 2026). A non-admin learns nothing about a key that
 *    is not theirs (NOT_FOUND);
 *  - what: a live key only (not revoked, switched off or expired), unless
 *    the caller sets a whole AI's access (`notLiveToo`: a key switched off
 *    or ended but not revoked gets the same set, so it never comes alive
 *    wider than what the person chose); a revoked key never; never an
 *    app's key (changed on the app's page, where its approved requests live);
 *    a role is the caller's own, or (an admin keeping a member's key's
 *    lineage) the key owner's;
 *  - how: one grant set per key (`GrantRepository.attachMany` revokes the
 *    previous set in the same transaction), then the hosted-agent clip
 *    (`clipHostedAgentGrants`): a hosted agent's key stays within its
 *    computer, and a computer's change re-clips the agents it hosts.
 *
 * The caller is a signed-in session (each door checks that itself, before
 * calling). Pure of the tRPC layer: it throws TRPCError for the door to pass.
 */

import { TRPCError } from "@trpc/server";
import {
  and,
  db,
  eq,
  GrantRepository,
  GrantRoleRepository,
  isNull,
} from "@synap/database";
import { apiKeys, grants } from "@synap/database/schema";
import { isAppPublicId } from "@synap-core/types/membrane";
import { dispatchOwed, oweEvent } from "@synap/events";
import { auditLog } from "../utils/audit-log.js";
import { isPodAdmin } from "../utils/workspace-role.js";
import {
  assertGrantInput,
  clipHostedAgentGrants,
  type GrantInput,
} from "./key-grant.js";

export interface ReplacedKeyGrants {
  readonly keyId: string;
  /** The principal the key belongs to (`api_keys.user_id`). */
  readonly principalUserId: string;
}

export async function replaceKeyGrants(args: {
  keyId: string;
  grants: readonly GrantInput[];
  actorId: string;
  /**
   * Also write a key that is switched off (pending an approval) or ended,
   * but not revoked: `access.change` setting an AI's whole access, so a key
   * that comes alive later holds what the person chose, nothing wider.
   */
  notLiveToo?: boolean;
}): Promise<ReplacedKeyGrants> {
  const { actorId } = args;
  const key = await db.query.apiKeys.findFirst({
    where: eq(apiKeys.id, args.keyId),
  });
  const ownKey =
    !!key && (key.userId === actorId || key.linkedUserId === actorId);
  // A pod admin may change any key on the pod (decision 2, 29 Nov 2026).
  // A non-admin learns nothing about a key that is not theirs.
  if (!key || (!ownKey && !(await isPodAdmin(actorId)))) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "API key not found",
    });
  }
  // The person the key acts for: the stored grants' roles are theirs.
  const keyOwnerId = key.linkedUserId ?? key.userId;
  if (
    key.revokedAt ||
    (!args.notLiveToo &&
      (!key.isActive ||
        (key.expiresAt && key.expiresAt.getTime() <= Date.now())))
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This key no longer works — there is nothing to change.",
    });
  }
  const [appGrant] = await db
    .select({ clientId: grants.clientId })
    .from(grants)
    .where(and(eq(grants.apiKeyId, key.id), isNull(grants.revokedAt)))
    .limit(1);
  if (isAppPublicId(appGrant?.clientId)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "This key belongs to an app — change its access on the app's page.",
    });
  }
  const roles = new GrantRoleRepository(db);
  for (const grant of args.grants) {
    assertGrantInput(grant);
    // A role the caller may use (a pod role, or their own), or (an admin
    // keeping a member's key's lineage) one the key owner may use.
    if (
      grant.roleId &&
      !(await roles.findUsable(actorId, grant.roleId)) &&
      (keyOwnerId === actorId ||
        !(await roles.findUsable(keyOwnerId, grant.roleId)))
    ) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "That role is not available to you.",
      });
    }
  }

  // The new grant set and its fact commit together (durable events W-d2):
  // the repository's own transaction runs as a savepoint of this one.
  const owed = await db.transaction(async (tx) => {
    await new GrantRepository(tx).attachMany(
      args.grants.map((grant) => ({
        apiKeyId: key.id,
        principalUserId: key.userId,
        onBehalfOf: key.linkedUserId ?? key.userId,
        permissions: grant.permissions,
        workspaceIds: grant.workspaceIds ?? null,
        projectIds: grant.projectIds ?? null,
        entityIds: grant.entityIds ?? null,
        expiresAt: key.expiresAt ?? null,
        label: grant.label ?? null,
        roleId: grant.roleId ?? null,
        presetId: grant.presetId ?? null,
        createdBy: actorId,
      }))
    );
    return oweEvent(tx, {
      subjectType: "apiKey",
      action: "update",
      subjectId: key.id,
      userId: actorId,
      workspaceId: null,
      data: {},
      delivery: "full",
    });
  });
  // A hosted agent's key stays within its computer; a computer's change
  // re-clips the agents it hosts (MACHINE-IDENTITY-PLAN §2c).
  await clipHostedAgentGrants(key.userId, actorId);

  // The audit row IS the fact's one events row (same type, the owed id).
  await auditLog({
    subjectType: "apiKey",
    action: "update",
    phase: "completed",
    subjectId: key.id,
    userId: actorId,
    data: {
      grants: args.grants.map((g) => ({
        permissions: g.permissions,
        workspaceIds: g.workspaceIds ?? null,
      })),
    },
    id: owed.id,
    timestamp: owed.at,
  });
  await dispatchOwed(owed);
  return { keyId: key.id, principalUserId: key.userId };
}
