/**
 * The pod admin's HALF of a private space's update: what of it every space
 * reads. An admin sees those lines alone, with no name of the space, and
 * answers without entering it. A yes is written with the owner's own half
 * (now, when the owner answered first; with their yes otherwise): nothing
 * pod-wide is made for a space whose owner refuses it.
 */
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import { withAdvisoryLock } from "@synap/database";
import type {
  PackageUpdatePart,
  PackageUpdatePartResult,
} from "@synap-core/types/package-updates";
import type { Context } from "../../types/context.js";
import { BASE_DEFAULTS_SLUG } from "../template-apply/base-defaults.js";
import { finishBothHalves, ownerPlan } from "./owner-update.js";
import { refuseAgentCaller } from "./refusals.js";
import { presentOwners, waitsForOf } from "./space-writers.js";
import { listSpacePackages, type InstalledPackage } from "./standing.js";
import {
  answeredPart,
  answerFor,
  partId,
  readHalves,
  recordHalf,
  UPDATE_LOCK,
} from "./update-halves.js";

const logger = createLogger({ module: "admin-part" });

interface Part extends PackageUpdatePart {
  pkg: InstalledPackage;
  workspaceId: string;
  version: string;
  /** Whose half it completes: the owner who answered, else the space's owner. */
  ownerId: string;
  ownerSaidYes: boolean;
  answered: boolean;
}

/** Every private space's part for the pod's admins, answered ones included. */
async function allParts(slug?: string): Promise<Part[]> {
  const waits = (await listSpacePackages()).filter(
    (p) =>
      p.hasUpdate === true &&
      p.latestVersion &&
      p.slug !== BASE_DEFAULTS_SLUG &&
      (slug === undefined || p.slug === slug)
  );
  const who = await waitsForOf([
    ...new Set(waits.flatMap((p) => p.workspaceIds)),
  ]);
  const withOwner = [...who].filter(([, w]) => w === "owner").map(([id]) => id);
  const owners = await presentOwners(withOwner);
  const out: Part[] = [];
  for (const pkg of waits)
    for (const workspaceId of pkg.workspaceIds) {
      const [firstOwner, ...others] = owners.get(workspaceId) ?? [];
      if (!firstOwner) continue;
      const version = pkg.latestVersion!;
      const at = { workspaceId, slug: pkg.slug, version };
      try {
        const said = await readHalves(workspaceId, pkg.slug, version);
        const by = said.owner?.by;
        const ownerId = by && others.includes(by) ? by : firstOwner;
        const lines = (await ownerPlan(ownerId, pkg, workspaceId)).forAdmin!;
        if (lines.length === 0) continue;
        out.push({
          id: partId(at, lines),
          lines,
          pkg,
          workspaceId,
          version,
          ownerId,
          ownerSaidYes: !!said.owner,
          answered: answerFor(said.admin, lines) !== undefined,
        });
      } catch (err) {
        // One space that cannot be read does not hide the others.
        logger.warn({ err, ...at }, "a space's part for the pod was not read");
      }
    }
  return out;
}

/** What waits for a pod admin's answer. */
export const waitingParts = async (): Promise<Part[]> =>
  (await allParts()).filter((p) => !p.answered);

/** The same, as an admin reads it: the lines, and no space. */
export const partsForAdmins = async (): Promise<PackageUpdatePart[]> =>
  (await waitingParts()).map(({ id, lines }) => ({ id, lines }));

/** A pod admin's answer. The door proved they are one. */
export async function answerAdminPart(
  ctx: Pick<Context, "userId"> & { agentUserId?: string | null },
  input: { id: string; answer: "yes" | "no" }
): Promise<PackageUpdatePartResult> {
  refuseAgentCaller(ctx, "Only a person answers for the pod.");
  const userId = ctx.userId as string;
  const shown = (await allParts()).find((p) => p.id === input.id);
  const result = shown
    ? await withAdvisoryLock(UPDATE_LOCK, shown.pkg.slug, () =>
        answerUnderLock(userId, input)
      )
    : await notShown(input.id);
  const { syncSpaceUpdateNotices } = await import("./space-update-notices.js");
  await syncSpaceUpdateNotices();
  return result;
}

/** Not there any more: somebody answered it, or it changed since. */
async function notShown(id: string): Promise<PackageUpdatePartResult> {
  if (await answeredPart(id)) return { outcome: "already" };
  throw new TRPCError({
    code: "CONFLICT",
    message:
      "These parts changed since they were shown. Review them again. Nothing was written.",
  });
}

async function answerUnderLock(
  userId: string,
  { id, answer }: { id: string; answer: "yes" | "no" }
): Promise<PackageUpdatePartResult> {
  const part = (await allParts()).find((p) => p.id === id);
  if (!part) return notShown(id);
  if (part.answered) return { outcome: "already" };
  const { workspaceId, version, lines, pkg } = part;
  if (part.ownerSaidYes) {
    const { landed, warning } = await finishBothHalves({
      ownerId: part.ownerId,
      pkg,
      workspaceId,
      admin: answer,
      lines,
    });
    // Not landed: it stays offered, so the same answer finishes it.
    if (!landed)
      return {
        outcome: "unfinished",
        warning: warning ?? "Part of it did not apply. Answer again to finish.",
      };
  }
  await recordHalf(
    { workspaceId, slug: pkg.slug, version },
    {
      admin: {
        said: answer,
        by: userId,
        at: new Date().toISOString(),
        id,
        lines,
      },
    }
  );
  if (answer === "no") return { outcome: "left-out" };
  return { outcome: part.ownerSaidYes ? "added" : "agreed" };
}
