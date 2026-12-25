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
import {
  isAcceptable,
  listSpacePackages,
  type InstalledPackage,
} from "./standing.js";
import { isFor, shownAsk } from "./admin-asks.js";
import {
  notAnswered,
  answeredPart,
  answerFor,
  askOwnerAgain,
  partId,
  readHalves,
  recordHalf,
  UPDATE_LOCK,
  type AdminAnswer,
  type AdminHalf,
} from "./update-halves.js";

const logger = createLogger({ module: "admin-part" });

interface Part extends AdminHalf {
  id: string;
  /** What of it is still to answer: all, or the boxes they did not see. */
  open: AdminHalf;
  pkg: InstalledPackage;
  workspaceId: string;
  version: string;
  /** Whose half it completes: the owner who answered, else the space's owner. */
  ownerId: string;
  ownerSaidYes: boolean;
  /** No admin is in the space: its part is listed for them. */
  forAdmins: boolean;
  adminSaid: "yes" | "no" | undefined;
  answer: AdminAnswer | undefined;
}

const isEmpty = ({ lines, asks }: AdminHalf): boolean =>
  lines.length === 0 && asks.length === 0;

/**
 * Every waiting update of a space with an owner, and what of it is left for a
 * pod admin now (`lines`, read each time: it may have come another way since).
 */
async function halvesNow(slug?: string): Promise<Part[]> {
  const waits = (await listSpacePackages()).filter(
    (p) =>
      p.hasUpdate === true &&
      isAcceptable(p) &&
      p.latestVersion &&
      p.slug !== BASE_DEFAULTS_SLUG &&
      (slug === undefined || p.slug === slug)
  );
  const ids = [...new Set(waits.flatMap((p) => p.workspaceIds))];
  const who = await waitsForOf(ids);
  const owners = await presentOwners(ids);
  const out: Part[] = [];
  for (const pkg of waits)
    for (const workspaceId of pkg.workspaceIds) {
      const [firstOwner, ...others] = owners.get(workspaceId) ?? [];
      if (!firstOwner) continue;
      const version = pkg.latestVersion!;
      const at = { workspaceId, slug: pkg.slug, version };
      try {
        const said = await readHalves(workspaceId, pkg.slug, version);
        // An admin in the space takes the whole update there; a yes already
        // given by its owner is still finished.
        const forAdmins = who.get(workspaceId) === "owner";
        if (!forAdmins && !said.owner) continue;
        // It waits for its owner's key: nobody is asked before they say it is there.
        if (pkg.hasUpdate !== true && !said.owner) continue;
        const by = said.owner?.by;
        const ownerId = by && others.includes(by) ? by : firstOwner;
        const { half } = await ownerPlan(ownerId, pkg, workspaceId);
        const adminSaid = answerFor(said.admin, half);
        const open = notAnswered(said.admin, half);
        out.push({
          // One answered keeps the id it was answered by.
          id: (adminSaid && said.admin?.id) || partId(at, open),
          ...half,
          open,
          pkg,
          workspaceId,
          version,
          ownerId,
          ownerSaidYes: !!said.owner,
          forAdmins,
          answer: said.admin,
          adminSaid,
        });
      } catch (err) {
        // One space that cannot be read does not hide the others.
        logger.warn({ err, ...at }, "a space's part for the pod was not read");
      }
    }
  return out;
}

/** The parts of private spaces, answered ones included. */
const allParts = async (slug?: string): Promise<Part[]> =>
  (await halvesNow(slug)).filter((p) => p.forAdmins && !isEmpty(p));

/** What waits for a pod admin's answer. */
export const waitingParts = async (): Promise<Part[]> =>
  (await allParts()).filter((p) => !p.adminSaid);

/**
 * Finish the updates whose owner said yes and where nothing is left for an
 * admin to answer: they answered, or what it needed arrived another way.
 */
export async function finishSettled(): Promise<void> {
  const settled = (p: Part) => p.ownerSaidYes && (isEmpty(p) || !!p.adminSaid);
  for (const { pkg, workspaceId } of (await halvesNow()).filter(settled))
    await withAdvisoryLock(UPDATE_LOCK, pkg.slug, async () => {
      const now = (await halvesNow(pkg.slug)).find(
        (p) => p.workspaceId === workspaceId && settled(p)
      );
      if (now) await finish(now, now.adminSaid ? now.answer : undefined);
    });
}

/**
 * Both halves are answered: write what is left. When it does not land, the
 * owner is asked again, with the detail: it is their space's.
 */
async function finish(
  part: Part,
  answer: AdminAnswer | undefined
): Promise<boolean> {
  const { pkg, workspaceId, ownerId, version } = part;
  const at = { workspaceId, slug: pkg.slug, version };
  try {
    if (await finishBothHalves({ ownerId, pkg, workspaceId, answer }))
      return true;
  } catch (err) {
    logger.warn({ err, ...at }, "an answered update did not finish");
  }
  await askOwnerAgain(at);
  return false;
}

/** What of it this admin reads. */
const openFor = (part: Part, userId: string | undefined): AdminHalf => ({
  lines: part.open.lines,
  asks: part.open.asks.filter((a) => isFor(a, userId)),
  folded: part.open.folded.filter((a) => isFor(a, userId)),
});

/** What waits for the answer of this one. */
export const partsWaitingFor = (
  parts: readonly Part[],
  userId: string | undefined
): Part[] => parts.filter((p) => !isEmpty(openFor(p, userId)));

/** The same, as this admin reads it: the lines, and no space. */
export const partsForAdmins = async (
  userId?: string
): Promise<PackageUpdatePart[]> =>
  partsWaitingFor(await waitingParts(), userId).map((p) => {
    const { lines, asks, folded } = openFor(p, userId);
    return {
      id: p.id,
      lines,
      ...(asks.length + folded.length > 0
        ? { choices: [...asks, ...folded].map(shownAsk) }
        : {}),
    };
  });

/** A pod admin's answer. The door proved they are one. */
export async function answerAdminPart(
  ctx: Pick<Context, "userId"> & { agentUserId?: string | null },
  input: PartAnswer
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
  throw partChanged();
}

const partChanged = (): TRPCError =>
  new TRPCError({
    code: "CONFLICT",
    message:
      "These parts changed since they were shown. Review them again. Nothing was written.",
  });

interface PartAnswer {
  id: string;
  answer: "yes" | "no";
  acceptItems?: string[];
  shownItems?: string[];
}

async function answerUnderLock(
  userId: string,
  { id, answer, acceptItems, shownItems }: PartAnswer
): Promise<PackageUpdatePartResult> {
  const part = (await allParts()).find((p) => p.id === id);
  if (!part) return notShown(id);
  // Answered, and still here: the space's owner has not finished theirs.
  if (part.adminSaid) return { outcome: "already-waits" };
  const { workspaceId, version, lines, pkg, open, answer: before } = part;
  const mine = openFor(part, userId);
  const boxes = new Set([...mine.asks, ...mine.folded].map((a) => a.id));
  const shown = new Set(shownItems);
  if (
    [...shown].some((s) => !boxes.has(s)) ||
    acceptItems?.some((a) => !shown.has(a))
  )
    throw partChanged();
  // Only boxes are left: the rest was agreed to, and stays so.
  const kept = open.lines.length === 0 ? before : undefined;
  const ticked = [
    ...(kept?.ticked ?? []),
    ...(answer === "yes" ? (acceptItems ?? []) : []),
  ];
  const admin: AdminAnswer = {
    said: kept?.said ?? answer,
    by: userId,
    at: new Date().toISOString(),
    id,
    lines,
    choices: [...(kept?.choices ?? []), ...shown],
    ticked,
  };
  await recordHalf({ workspaceId, slug: pkg.slug, version }, { admin });
  // Kept, and written once, with the last box they have not seen.
  if (!answerFor(admin, part)) return { outcome: "partly" };
  // The detail of what did not land is the space's: said to its owner alone.
  if (part.ownerSaidYes && !(await finish(part, admin)))
    return {
      outcome: "unfinished",
      warning: "The rest of this update waits in a space you cannot see.",
    };
  if (admin.said === "no" || lines.length + ticked.length === 0)
    return { outcome: "left-out" };
  return { outcome: part.ownerSaidYes ? "added" : "agreed" };
}
