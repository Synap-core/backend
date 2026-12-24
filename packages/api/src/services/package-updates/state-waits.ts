/**
 * A write refused because its value is not an option of its field, when an
 * update of the space's template would add that option: say so, with where to
 * accept it. Without it the refusal read "Value 'x' not in enum: ..." and
 * nothing named the update that would fix it.
 *
 * What waits is read from the ONE engine pass the update page's preview runs
 * (`reconcileWorkspaceFromDefinition`, `dryRun`, `accepted: "update"`, on the
 * layers `templateLayersFor` gives): its `enumsUpdated[].added` names the
 * options the update brings. No second derivation of "what the update adds".
 *
 * Only after a refusal, and bounded: one read per space at a time, shared by
 * every refusal that arrives meanwhile, kept briefly, with a time limit. A
 * limit reached or a failed read answers nothing (the caller keeps today's
 * plain message) and is logged: never "no update waits".
 *
 * Who is told what follows who can ACCEPT it (`waitsForOf`, `spacesWritableBy`:
 * the one answer the notices read): a pod admin who writes in the space gets
 * the update page; the owner of a space no admin writes in gets the page that
 * owner accepts on; anyone else who may see the space is told who can, with no
 * link and no name of a space they may not see; the rest learn nothing new.
 *
 * The space's own template and the extensions on it are read the same way:
 * each one the update page offers for this space is asked, so a state an
 * extension's update adds is found too.
 */

import { createLogger } from "@synap-core/core";
import {
  db,
  eq,
  isPackOff,
  readTemplateState,
  workspaces,
  type RefusedOption,
} from "@synap/database";
import { profiles } from "@synap/database/schema";
import { packageUpdateReviewPath } from "@synap-core/types/package-updates";

import { getWorkspaceRole, isPodAdmin } from "../../utils/workspace-role.js";
import { readUpdateEnginePass } from "./update-engine-pass.js";
import { spacesWritableBy, waitsForOf } from "./space-writers.js";
import { BASE_DEFAULTS_SLUG } from "../template-apply/base-defaults.js";

const logger = createLogger({ module: "package-update-state-waits" });

/** The stable machine-readable code of this refusal (`data.reasonCode` on tRPC). */
export const STATE_WAITS_FOR_UPDATE = "STATE_WAITS_FOR_UPDATE";

/** How long one read may take before the plain message is kept. */
export const STATE_WAITS_LIMIT_MS = 5_000;
/** How long a space's answer (or its failure) is reused by the next refusals. */
export const STATE_WAITS_KEEP_MS = 30_000;
/** After one read ran past its limit, a space's lookups are skipped this long. */
export const STATE_WAITS_SKIP_MS = 60_000;

/** The options a space's waiting update adds, per kind and field. */
export interface WaitingStates {
  /** The template the space follows: the update page's slug. */
  slug: string;
  /** `slug`: the package whose update adds them (the space's or an extension's). */
  added: Array<{
    slug: string;
    profile: string;
    field: string;
    keys: string[];
  }>;
}

const inflight = new Map<string, Promise<WaitingStates | null>>();
const kept = new Map<string, { at: number; value: WaitingStates | null }>();
const slow = new Map<string, number>();

async function readWaitingStates(
  workspaceId: string,
  userId: string
): Promise<WaitingStates | null> {
  const [ws] = await db
    .select({
      settings: workspaces.settings,
      packageSlug: workspaces.packageSlug,
    })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  const state = ws ? readTemplateState(ws.settings, ws) : null;
  const slug = state?.slug ?? null;
  // No template, or Synap's defaults (they add no options): nothing waits.
  if (!slug || slug === BASE_DEFAULTS_SLUG) return { slug: "", added: [] };
  // Only an update that waits FOR THIS SPACE can be accepted there: the list
  // with one entry per space (`listSpacePackages`, as the accept paths read it,
  // not the page's list that merges spaces by template, where another space's
  // waiting update would count here). A space that is up to date, that said no,
  // or where somebody removed the state, has nothing to accept: the plain
  // refusal stands.
  // Imported here: `standing.ts` reaches the routers, which import `trpc.ts`,
  // which imports this file (a static import is a cycle at load).
  const { listInstalledPackages } = await import("./standing.js");
  const listed = await listInstalledPackages();
  // The space's own template, then each extension on it that is switched on.
  const slugs = [
    slug,
    ...(state?.packs ?? []).filter((p) => !isPackOff(p)).map((p) => p.slug),
  ];
  const offered = slugs.filter((one) =>
    listed.some(
      (p) =>
        p.kind === "workspace" &&
        p.slug === one &&
        p.hasUpdate === true &&
        p.workspaceIds.includes(workspaceId)
    )
  );
  const added: WaitingStates["added"] = [];
  for (const one of offered) {
    // The engine is asked exactly what the update page asks (one shared pass).
    const { report } = await readUpdateEnginePass({
      userId,
      workspaceId,
      slug: one,
    });
    for (const e of report.properties.enumsUpdated)
      if (e.added.length > 0)
        added.push({
          slug: one,
          profile: e.profile,
          field: e.slug,
          keys: e.added.map((a) => a.key),
        });
  }
  return { slug, added };
}

/**
 * The waiting states of a space: shared by concurrent refusals, kept for
 * `STATE_WAITS_KEEP_MS`, abandoned (null, logged) past `STATE_WAITS_LIMIT_MS`
 * or when it fails. A read past its limit keeps running and fills the keep.
 */
export async function waitingStatesOf(
  workspaceId: string,
  userId: string
): Promise<WaitingStates | null> {
  // A read that hung lately: no refusal waits on it again for a while.
  const slowAt = slow.get(workspaceId);
  if (slowAt !== undefined && Date.now() - slowAt < STATE_WAITS_SKIP_MS)
    return null;
  const hit = kept.get(workspaceId);
  if (hit && Date.now() - hit.at < STATE_WAITS_KEEP_MS) return hit.value;
  let read = inflight.get(workspaceId);
  if (!read) {
    read = readWaitingStates(workspaceId, userId)
      .catch((err: unknown) => {
        logger.warn(
          { err, workspaceId },
          "Could not read the update waiting on a space: the plain refusal stands"
        );
        return null;
      })
      .then((value) => {
        kept.set(workspaceId, { at: Date.now(), value });
        return value;
      })
      .finally(() => inflight.delete(workspaceId));
    inflight.set(workspaceId, read);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      slow.set(workspaceId, Date.now());
      logger.warn(
        { workspaceId, limitMs: STATE_WAITS_LIMIT_MS },
        "Reading the update waiting on a space took too long: the plain refusal stands"
      );
      resolve(null);
    }, STATE_WAITS_LIMIT_MS);
  });
  try {
    return await Promise.race([read, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** What a refusal says when a waiting update adds the refused state. */
export interface StateWaitsHint {
  sentence: string;
  /** Only for someone who may accept the update. */
  reviewUrl?: string;
}

/**
 * The hint for a refusal of `refused` values on a kind (`profileId`) in a
 * space, for `userId`; null when the plain message stands. Throws only what
 * the caller should catch and fold into the plain message.
 */
export async function stateWaitsHint(input: {
  userId: string | null | undefined;
  workspaceId: string | null;
  profileId: string;
  refused: readonly RefusedOption[];
}): Promise<StateWaitsHint | null> {
  const { userId, workspaceId } = input;
  if (!userId || !workspaceId || input.refused.length === 0) return null;
  // Who sees what: anyone who cannot see the space learns nothing new.
  const [member, admin] = await Promise.all([
    getWorkspaceRole(userId, workspaceId),
    isPodAdmin(userId),
  ]);
  if (member === undefined && !admin) return null;

  const [profile] = await db
    .select({ slug: profiles.slug })
    .from(profiles)
    .where(eq(profiles.id, input.profileId))
    .limit(1);
  if (!profile) return null;
  const waiting = await waitingStatesOf(workspaceId, userId);
  if (!waiting) return null;
  const hit = waiting.added.find(
    (a) =>
      a.profile === profile.slug &&
      input.refused.some(
        (r) => a.field === r.field && r.rejected.some((v) => a.keys.includes(v))
      )
  );
  if (!hit) return null;
  const many = input.refused.reduce((n, r) => n + r.rejected.length, 0) > 1;
  const what = many ? "these states" : "this state";
  const says = `An update of this space adds ${what}.`;
  // Who can accept it, as the notices read it: an admin who writes in the
  // space, else its owner, else nobody.
  const [writes, waits] = await Promise.all([
    spacesWritableBy([userId], [workspaceId]),
    waitsForOf([workspaceId]),
  ]);
  const waitsFor = waits.get(workspaceId);
  if (admin && writes.has(workspaceId) && waitsFor === undefined) {
    const reviewUrl = packageUpdateReviewPath(hit.slug);
    return { sentence: `${says} Accept it first: ${reviewUrl}`, reviewUrl };
  }
  if (member === "owner" && waitsFor === "owner") {
    const reviewUrl = packageUpdateReviewPath(hit.slug, workspaceId);
    return { sentence: `${says} Accept it first: ${reviewUrl}`, reviewUrl };
  }
  // No link, and no name of a space the reader may not see.
  if (waitsFor === "owner")
    return { sentence: `${says} Ask the owner of this space to accept it.` };
  if (waitsFor === "nobody")
    return { sentence: `${says} No one can accept it at the moment.` };
  return {
    sentence: admin
      ? `${says} Ask a pod admin who is in this space to accept it.`
      : `${says} Ask a pod admin to accept this space's update.`,
  };
}
