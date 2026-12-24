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
 * Who is told what: someone who may accept the update (a pod admin, the right
 * the update page asks, `isPodAdmin`) gets the link; another member of the
 * space is told to ask a pod admin; anyone else learns nothing new.
 */

import { createLogger } from "@synap-core/core";
import {
  db,
  eq,
  readTemplateState,
  reconcileWorkspaceFromDefinition,
  workspaces,
  type RefusedOption,
  type WorkspaceDefinitionInput,
} from "@synap/database";
import { profiles } from "@synap/database/schema";
import { unfilteredAiFanoutError } from "@synap-core/types/automations";
import { packageUpdateReviewPath } from "@synap-core/types/package-updates";

import { getWorkspaceRole, isPodAdmin } from "../../utils/workspace-role.js";
import { withoutItemsElsewhere } from "../template-apply/template-item-moves.js";
import {
  readTemplateItems,
  templateLayersFor,
} from "../template-apply/template-items.js";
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
  added: Array<{ profile: string; field: string; keys: string[] }>;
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
  const slug = ws ? (readTemplateState(ws.settings, ws)?.slug ?? null) : null;
  // No template, or Synap's defaults (they add no options): nothing waits.
  if (!slug || slug === BASE_DEFAULTS_SLUG) return { slug: "", added: [] };
  // Only an update the update page OFFERS for this space can be accepted
  // there: one read of that page's list (`listInstalledPackages`, the rule
  // every surface reads). A space that is up to date, where somebody removed
  // the state, has nothing to accept: the plain refusal stands.
  // Imported here: `standing.ts` reaches the routers, which import `trpc.ts`,
  // which imports this file (a static import is a cycle at load).
  const { listInstalledPackages } = await import("./standing.js");
  const offered = (await listInstalledPackages()).some(
    (p) =>
      p.kind === "workspace" &&
      p.slug === slug &&
      p.hasUpdate === true &&
      p.workspaceIds.includes(workspaceId)
  );
  if (!offered) return { slug, added: [] };
  const layers = await templateLayersFor({ slug, workspaceId });
  // Ask the engine what the update page asks: the definition without the items
  // that wait in another template (same read, same cut).
  const layerOne = layers.layerOne as unknown as WorkspaceDefinitionInput;
  const layerTwo = layers.layerTwo as unknown as {
    playbooks?: Array<{ name: string } & Record<string, unknown>>;
  };
  const items = await readTemplateItems({
    workspaceId,
    packageSlug: slug,
    definition: layerOne,
    playbooks: layerTwo.playbooks,
    removedItems: layers.layerTwo.removedItems,
    userId,
  });
  const report = await reconcileWorkspaceFromDefinition({
    validateFlow: unfilteredAiFanoutError,
    workspaceId,
    userId,
    definition: withoutItemsElsewhere(layerOne, items.moves),
    movedViewsChecked: true,
    installedByPackage: slug,
    accepted: "update",
    dryRun: true,
  });
  return {
    slug,
    added: report.properties.enumsUpdated
      .filter((e) => e.added.length > 0)
      .map((e) => ({
        profile: e.profile,
        field: e.slug,
        keys: e.added.map((a) => a.key),
      })),
  };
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
  const adds = input.refused.some((r) =>
    waiting.added.some(
      (a) =>
        a.profile === profile.slug &&
        a.field === r.field &&
        r.rejected.some((v) => a.keys.includes(v))
    )
  );
  if (!adds) return null;
  const many = input.refused.reduce((n, r) => n + r.rejected.length, 0) > 1;
  const what = many ? "these states" : "this state";
  return admin
    ? {
        sentence: `An update of this space adds ${what}. Accept it first: ${packageUpdateReviewPath(waiting.slug)}`,
        reviewUrl: packageUpdateReviewPath(waiting.slug),
      }
    : {
        sentence: `An update of this space adds ${what}. Ask a pod admin to accept this space's update.`,
      };
}
