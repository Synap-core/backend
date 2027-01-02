/**
 * A PUBLIC LINK, COPIED AGAIN (0613). Its token is kept encrypted
 * (`kept-token.ts`), and this is the one place it is read back.
 *
 *   sealed   when a publish makes the token (`applyPublish`), through the
 *            field-crypto door. A pod with no field key keeps nothing: the
 *            link is then handed out once, as before.
 *   opened   by {@link publicLink} alone, for one record at a time, to a
 *            signed-in person (on a Synap app, one who signed in minutes
 *            ago: the door is a `credentialProcedure`) who may stop that link ({@link loadManagedRecord},
 *            what `revokePublication` itself asks). Never to a key or an agent.
 *   cleared  when the link is stopped, in the same write (`revokePublication`);
 *            the table's own trigger holds every other revoke to it.
 *
 * A public read still finds a token by its hash alone. No listing, status or
 * error carries the token or its sealed form. Each time a link is handed back,
 * one audit line says which share and to whom, never the link.
 */

import { and, desc, eq, getDb, isNull } from "@synap/database";
import { resourceShares } from "@synap/database/schema";
import { auditLog } from "../../utils/audit-log.js";
import { sharePageUrl } from "../../utils/deep-links.js";
import { openShareToken } from "./kept-token.js";
import { isPublicationLive } from "./publication-live.js";
import {
  assertOpensText,
  loadManagedRecord,
  podAdminDrawsBody,
  versionRunsScripts,
  type PublishRequest,
} from "./publish-service.js";
import { assertHumanSession, type ShareActor } from "./share-service.js";

export interface PublicLink {
  /** The page a person opens, or null. */
  link: string | null;
  /**
   * Why there is none: no link is live, it was not kept (made before links
   * were, or this pod cannot encrypt it), or the pod hands out no page for it.
   */
  missing: "not_live" | "not_kept" | "no_address" | null;
}

/** A record's live public link, for whoever may stop it and open its text. */
export async function publicLink(
  actor: ShareActor,
  req: PublishRequest
): Promise<PublicLink> {
  assertHumanSession(actor, "Copying a public link");
  const database = await getDb();
  const record = await loadManagedRecord(database, actor.userId, req);
  await assertOpensText(actor.userId, record);
  const [row] = await database
    .select({
      id: resourceShares.id,
      audience: resourceShares.audience,
      resourceType: resourceShares.resourceType,
      state: resourceShares.state,
      revokedAt: resourceShares.revokedAt,
      expiresAt: resourceShares.expiresAt,
      publishedAt: resourceShares.publishedAt,
      siteShareId: resourceShares.siteShareId,
      pin: resourceShares.publishedDocumentVersionId,
      tokenHash: resourceShares.tokenHash,
      tokenEncrypted: resourceShares.tokenEncrypted,
    })
    .from(resourceShares)
    .where(
      and(
        eq(resourceShares.resourceType, record.kind),
        eq(resourceShares.resourceId, record.id),
        eq(resourceShares.audience, "public"),
        isNull(resourceShares.revokedAt),
        isNull(resourceShares.siteShareId)
      )
    )
    .orderBy(desc(resourceShares.createdAt))
    .limit(1);
  if (!row || !isPublicationLive({ ...row, hasToken: !!row.tokenHash })) {
    return { link: null, missing: "not_live" };
  }
  const token = openShareToken(row);
  if (!token) return { link: null, missing: "not_kept" };
  const link = sharePageUrl(token, {
    podAdminDraws: await podAdminDrawsBody(database, record.documentId),
    runsScripts: await versionRunsScripts(database, record.documentId, row.pin),
  });
  if (!link) return { link: null, missing: "no_address" };
  auditLog({
    subjectType: "sharing",
    action: "copy_link",
    phase: "completed",
    subjectId: row.id,
    userId: actor.userId,
    workspaceId: record.workspaceId ?? undefined,
    data: {
      shareId: row.id,
      resourceType: record.kind,
      resourceId: record.id,
    },
  });
  return { link, missing: null };
}
