/**
 * WHERE A GITHUB ACCOUNT'S FACTS LAND (Sources, slice BE5; design fa4dc38b):
 * the space a person chose for one of their GitHub installations, kept on the
 * pod in `code_host_landings` (migration 0574). The installation itself is
 * the Control Plane's verified code-host record (`code-host.ts`); the pod
 * keeps only this choice.
 *
 *   READ    `readCodeHostLandings`: the caller's own landings through the
 *           access layer (`workspaceOwned`: a space they can no longer see
 *           is no landing), read by `connectors.sources`.
 *   DELIVER `readLandingsOfInstallation`: every person's choice for ONE
 *           installation, an exact system read (no person's access context:
 *           the delivery acts for each of them), used by
 *           `actOnCodeHostDelivery`.
 *   WRITE   `setCodeHostLanding`: the ONE door. The installation must be the
 *           caller's (the Control Plane's read of their connections says so,
 *           never the request), and the caller must be able to write in the
 *           space (`assertWorkspaceWrite`).
 *   FORGET  `forgetCodeHostLandings`: a disconnect drops the choice with it.
 */

import { TRPCError } from "@trpc/server";
import { and, db, eq } from "@synap/database";
import { codeHostLandings } from "@synap/database/schema";
import { AccessContext, scopedDb } from "../../access/index.js";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import { readCodeHostConnections } from "./code-host.js";

/** installationId → the space its facts land in. */
export async function readCodeHostLandings(
  access: AccessContext
): Promise<Map<string, string>> {
  const rows = await scopedDb(access).findMany<{
    installationId: string;
    workspaceId: string;
  }>(codeHostLandings, {
    where: eq(codeHostLandings.userId, access.userId),
    columns: { installationId: true, workspaceId: true },
  });
  return new Map(rows.map((r) => [r.installationId, r.workspaceId]));
}

/**
 * Every person's landing for ONE installation (the delivery's own read: an
 * event for installation I lands once for each person who chose a space for
 * it). An exact read by installation id; a failed read throws, it is never
 * "no landing".
 */
export async function readLandingsOfInstallation(
  installationId: string
): Promise<Array<{ userId: string; workspaceId: string }>> {
  return db
    .select({
      userId: codeHostLandings.userId,
      workspaceId: codeHostLandings.workspaceId,
    })
    .from(codeHostLandings)
    .where(eq(codeHostLandings.installationId, installationId));
}

/**
 * Choose (or change) the space one of the caller's installations brings its
 * facts into. NOT_FOUND when the installation is not theirs; FORBIDDEN when
 * they cannot write in the space. A failed Control Plane read throws as it
 * came (the caller maps it), never "not yours".
 */
export async function setCodeHostLanding(p: {
  userId: string;
  installationId: string;
  workspaceId: string;
}): Promise<{ installationId: string; workspaceId: string }> {
  const read = await readCodeHostConnections({
    podUserId: p.userId,
    repositories: false,
  });
  if (!read.connections.some((c) => c.installationId === p.installationId)) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "This GitHub account is not connected to your pod.",
    });
  }
  // The space is where the row will live: the caller must write there.
  await assertWorkspaceWrite(db, p.userId, { workspaceId: p.workspaceId });
  const now = new Date();
  await db
    .insert(codeHostLandings)
    .values({
      userId: p.userId,
      installationId: p.installationId,
      workspaceId: p.workspaceId,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [codeHostLandings.userId, codeHostLandings.installationId],
      set: { workspaceId: p.workspaceId, updatedAt: now },
    });
  return { installationId: p.installationId, workspaceId: p.workspaceId };
}

/** Drop the caller's landing for one installation, or for all of theirs. */
export async function forgetCodeHostLandings(p: {
  userId: string;
  installationId?: string;
}): Promise<void> {
  await db
    .delete(codeHostLandings)
    .where(
      p.installationId
        ? and(
            eq(codeHostLandings.userId, p.userId),
            eq(codeHostLandings.installationId, p.installationId)
          )
        : eq(codeHostLandings.userId, p.userId)
    );
}
