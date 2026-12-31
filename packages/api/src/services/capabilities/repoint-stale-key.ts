/**
 * Re-point a capability's tool to a NEW key when its fixed key is gone.
 *
 * A tool reads ONE fixed key through its `credentialRef` (`vault://<secret id>`).
 * When that secret is deleted (or never existed) and the person adds a new key
 * for the capability (`capabilities.credentials.add`), the tool kept reading the
 * dead ref: the new key was never used and Sources kept saying "Ready to
 * connect" (found by S5; founder decision, 22 Dec 2026: re-point it, in ONE
 * governed write, the binding staying explicit).
 *
 * The write is `tools.update` (the door a person uses to edit a tool): it clears
 * the workspace floor, resets the tool's approval (a changed credential is an
 * egress change), and files a PROPOSAL for an agent instead of writing.
 *
 * Only a STALE key is replaced: a ref that resolves to a live secret the caller
 * can use (their own, or a pod-wide one, the SAME predicate `loadConnState`
 * reads "connected" with) is never replaced silently; it is reported as kept.
 * Only the caller's own tools are touched: another person's tool is theirs.
 */

import {
  and,
  db,
  eq,
  drizzleSql,
  inArray,
  isNull,
  liveLinkWhere,
  or,
} from "@synap/database";
import { links, secrets, tools } from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import { usesToolCredential } from "@synap-core/types/capability-manifest";
import { makeVaultReference, vaultSecretIdOf } from "@synap-core/types/vault";
import { auditLog } from "../../utils/audit-log.js";

const logger = createLogger({ module: "repoint-stale-key" });

/** What `tools.update` answers; the one door this service writes through. */
export type UpdateToolDoor = (input: {
  id: string;
  credentialRef: string;
}) => Promise<{
  status: "updated" | "proposed";
  proposalId: string | null;
}>;

export interface KeyRepointOutcome {
  /** Tools now reading the new key. */
  repointed: string[];
  /** Tools whose re-point waits for a person's approval (an agent asked). */
  proposed: { toolId: string; proposalId: string }[];
  /** Tools still on their own live fixed key: nothing was replaced. */
  keptFixedKey: string[];
  /** Tools the re-point could not be written for, and why. */
  failed: { toolId: string; reason: string }[];
}

export const NO_KEY_REPOINT: KeyRepointOutcome = {
  repointed: [],
  proposed: [],
  keptFixedKey: [],
  failed: [],
};

export async function repointStaleToolKeys(input: {
  capabilityId: string;
  actorUserId: string;
  newSecretId: string;
  updateTool: UpdateToolDoor;
}): Promise<KeyRepointOutcome> {
  const { capabilityId, actorUserId, newSecretId } = input;
  const out: KeyRepointOutcome = {
    repointed: [],
    proposed: [],
    keptFixedKey: [],
    failed: [],
  };
  const newRef = makeVaultReference(newSecretId);

  // The capability's tools that read a fixed vault key, and are the caller's.
  const members = await db
    .select({
      id: tools.id,
      credentialRef: tools.credentialRef,
      createdBy: tools.createdBy,
      authBinding: tools.authBinding,
      workspaceId: tools.workspaceId,
    })
    .from(links)
    .innerJoin(tools, drizzleSql`${tools.id}::text = ${links.fromId}`)
    .where(
      and(
        eq(links.fromType, "tool"),
        eq(links.linkType, "member_of"),
        eq(links.toType, "capability"),
        eq(links.toId, capabilityId),
        liveLinkWhere()
      )
    );
  const mine = members.filter(
    (t) =>
      t.createdBy === actorUserId &&
      usesToolCredential(t.authBinding) &&
      t.credentialRef !== newRef &&
      vaultSecretIdOf(t.credentialRef)
  );
  if (mine.length === 0) return out;

  // Which of their refs still resolve for the caller (own or pod-wide, live).
  const refIds = [
    ...new Set(mine.map((t) => vaultSecretIdOf(t.credentialRef)!)),
  ];
  const live = new Set(
    (
      await db
        .select({ id: secrets.id })
        .from(secrets)
        .where(
          and(
            inArray(secrets.id, refIds),
            or(eq(secrets.userId, actorUserId), eq(secrets.isPodWide, true)),
            isNull(secrets.deletedAt)
          )
        )
    ).map((r) => r.id)
  );

  for (const t of mine) {
    if (live.has(vaultSecretIdOf(t.credentialRef)!)) {
      out.keptFixedKey.push(t.id);
      continue;
    }
    let res: Awaited<ReturnType<UpdateToolDoor>>;
    try {
      res = await input.updateTool({ id: t.id, credentialRef: newRef });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      logger.warn({ toolId: t.id, err }, "stale key re-point not written");
      out.failed.push({ toolId: t.id, reason });
      continue;
    }
    if (res.status === "proposed" && res.proposalId) {
      out.proposed.push({ toolId: t.id, proposalId: res.proposalId });
      continue;
    }
    // The update is the truth: the tool reads the new key now.
    out.repointed.push(t.id);
    // The tool's history: what it read, what it reads now, and why. A failure
    // here is logged apart; it never turns a written re-point into a failed one.
    try {
      await auditLog({
        subjectType: "tool",
        action: "update",
        phase: "completed",
        subjectId: t.id,
        userId: actorUserId,
        workspaceId: t.workspaceId ?? undefined,
        data: {
          id: t.id,
          reason: "fixed key gone; re-pointed to the key just added",
          capabilityId,
          from: t.credentialRef,
          to: newRef,
        },
      });
    } catch (err) {
      logger.error(
        { toolId: t.id, err },
        "stale key re-point written, but its audit entry was not"
      );
    }
  }
  return out;
}
