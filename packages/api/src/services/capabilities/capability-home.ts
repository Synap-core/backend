/**
 * WHERE A CAPABILITY'S ROWS LAND: the ONE decision, read by the applier
 * (`createCapabilityFromDefinition`: installs, updates, dependencies, a
 * connected provider) and by the check of a package from an added source
 * (`assertNoTakeover`).
 *
 *   first install    what the package says: the whole pod when every skill is
 *                    for the pod, else the space it is installed in;
 *   already here     where it is. An install never widens it and never sets up
 *                    a second one: widening is its owner's own choice.
 *
 * "Already here" is its ADDRESS and its recorded SOURCE (the template key, and
 * the catalog it came from), never its name.
 */
import { TRPCError } from "@trpc/server";
import { getWorkspaceMembership, type db as Db } from "@synap/database";
import { capabilities } from "@synap/database/schema";
import { installedFromKeyWhere, isFromCatalog } from "./container-address.js";
import { skillScopeAfterApply } from "./capability-drift.js";

export type CapabilityHome =
  | {
      /** `null` = the whole pod. */
      workspaceId: string | null;
      /** It is installed in this space already, and stays there. */
      kept: boolean;
      elsewhere?: undefined;
      otherCatalog?: undefined;
    }
  /** Installed in this space already, so nothing may be set up pod-wide. */
  | { elsewhere: string; otherCatalog?: undefined }
  /** One of the same key, from another catalog, is installed right there. */
  | { otherCatalog: true; elsewhere?: undefined };

/** One per space at most (`capabilities_template_key_scope_uq`). */
const MAX_HOMES = 1000;

interface HomeInput {
  key: string | null | undefined;
  skills: ReadonlyArray<{ scope?: unknown }>;
  /** The space the call is made in, when there is one. */
  workspaceId: string | null;
  /** The catalog it comes from; `null` = none said (an inline definition). */
  source: string | null;
}

export async function capabilityHome(
  db: typeof Db,
  input: HomeInput
): Promise<CapabilityHome> {
  const scopes = input.skills.map((s) => s.scope ?? "pod");
  const forThePod = scopes.length > 0 && scopes.every((s) => s === "pod");
  const declared = forThePod ? null : input.workspaceId;
  if (!input.key) return { workspaceId: declared, kept: false };

  const installed = await db
    .select({
      workspaceId: capabilities.workspaceId,
      metadata: capabilities.metadata,
    })
    .from(capabilities)
    .where(installedFromKeyWhere(input.key))
    .limit(MAX_HOMES);
  const mine = installed.filter((c) => isFromCatalog(c, input.source));
  if (
    input.workspaceId &&
    mine.some((c) => c.workspaceId === input.workspaceId)
  ) {
    return { workspaceId: input.workspaceId, kept: true };
  }
  // Another catalog's capability holds this very address.
  const landing = installed.find((c) => c.workspaceId === declared);
  if (landing && !mine.includes(landing)) return { otherCatalog: true };
  if (declared !== null || landing) {
    return { workspaceId: declared, kept: false };
  }
  const other = installed.find((c) => c.workspaceId !== null)?.workspaceId;
  return other ? { elsewhere: other } : { workspaceId: declared, kept: false };
}

/** The scope a skill is written with: a kept capability's never widens. */
export function skillScopeAtHome(
  declared: string | null | undefined,
  kept: boolean
): string {
  return kept
    ? skillScopeAfterApply(declared ?? "pod", "workspace")
    : (declared ?? "pod");
}

/** The refusal, naming the space only to its members. */
export async function notInstalledTwiceError(
  db: typeof Db,
  home: Exclude<CapabilityHome, { kept: boolean }>,
  input: { name: string; userId: string }
): Promise<TRPCError> {
  if (home.otherCatalog) {
    return new TRPCError({
      code: "CONFLICT",
      message: `"${input.name}" was not installed: another catalog's capability with the same key is installed here. Remove that one first.`,
      cause: { code: "CAPABILITY_FROM_ANOTHER_CATALOG" },
    });
  }
  const member = await getWorkspaceMembership(db, home.elsewhere, input.userId);
  const space = member
    ? await db.query.workspaces.findFirst({
        where: (w, { eq: is }) => is(w.id, home.elsewhere),
        columns: { name: true },
      })
    : null;
  return new TRPCError({
    code: "CONFLICT",
    message: `"${input.name}" is already installed in ${
      space?.name ? `the space "${space.name}"` : "another space"
    }, so it was not installed a second time. Whoever manages it there can open it to every space.`,
    cause: { code: "CAPABILITY_INSTALLED_ELSEWHERE" },
  });
}
