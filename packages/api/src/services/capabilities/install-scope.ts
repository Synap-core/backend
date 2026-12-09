/**
 * Where an install lands, and who may decide it (finding 15f4851e, decision
 * 8ec6b558: a pod member's install is a request).
 *
 * The space a caller NAMES is not where every install lands: a renderer
 * bundle, an agent template and a template never read it, and a capability
 * or skill whose skills are pod-scoped is read by every agent of the pod
 * (`visibleSkillsWhere`: `scope = 'pod'` is visible whatever its space). So
 * the decision is taken on the install's EFFECTIVE scope, derived here from
 * the kind and, for a capability or a skill, from its package:
 *   - pod-wide effect: only a pod admin installs it or approves it;
 *   - an effect inside one space: a pod admin, or an owner or admin of that
 *     space.
 * Every install door asks the same two questions through this module: the
 * direct path (`runMarketInstall`, `capabilities.install`, Hub
 * `/capabilities/apply`), the approval of a request (the install rung of the
 * review ladder, `routers/proposals/review-authority.ts`) and the executor
 * that applies an approved request.
 */

import { TRPCError } from "@trpc/server";
import { isSpaceManageRole } from "@synap-core/types/workspaces";
import { getWorkspaceRole, isPodAdmin } from "../../utils/workspace-role.js";
import {
  capabilityDependenciesOf,
  capabilityElementOf,
  skillElementOf,
} from "./package-element.js";

/** What an install touches once it is given a space: that space, or the pod. */
export type InstallReach = "pod" | "space";

/** Where an install lands: the whole pod, or one space. */
export type InstallScope =
  | { readonly scope: "pod" }
  | { readonly scope: "space"; readonly workspaceId: string };

export const POD_INSTALL_SCOPE: InstallScope = { scope: "pod" };

/**
 * What a kind's install reaches by construction, or `definition` when only
 * its package can say (a capability, a skill).
 *   - automation, view: written only into the acting space (both refuse
 *     without one);
 *   - cell: a cell type of the acting space when one is given;
 *   - template: `applyTemplate` ignores the named space (it finds or creates
 *     the space holding the slug, or layers onto its base) and can bring
 *     pod-scoped capabilities and kinds;
 *   - agent template, renderer bundle: pod-wide rows, no space at all.
 * A kind this list does not know is pod-wide: the stricter verdict.
 */
export function installReachOfKind(
  kind: string | null | undefined
): InstallReach | "definition" {
  switch (kind) {
    case "automation":
    case "view":
    case "cell":
      return "space";
    case "capability":
    case "skill":
      return "definition";
    default:
      return "pod";
  }
}

/**
 * A capability package's reach. Its skills keep the scope they declare
 * (default `pod`, as `createCapabilityFromDefinition` writes them), and a
 * pod-scoped skill is read pod-wide whatever space its row names. What it
 * requires is installed first, under this install's authority, and may be
 * pod-wide itself. So: one pod-scoped skill, or one dependency, and the
 * install reaches the pod.
 */
export function capabilityInstallReach(definition: unknown): InstallReach {
  if (!definition || typeof definition !== "object") return "pod";
  const element = capabilityElementOf(definition) as {
    key?: unknown;
    skills?: unknown;
  } | null;
  const skills = Array.isArray(element?.skills) ? element.skills : [];
  const podSkill = skills.some((s) => {
    const scope = (s as { scope?: unknown } | null)?.scope;
    return scope === undefined || scope === null || scope === "pod";
  });
  const key = typeof element?.key === "string" ? element.key : undefined;
  const requires = capabilityDependenciesOf(definition).some(
    (d) => d.slug !== key
  );
  return podSkill || requires ? "pod" : "space";
}

/**
 * A skill package's reach: `pod` (its default, as the marketplace install
 * writes it) is read by every agent of the pod; `workspace` and `user` stay
 * in the space or with the person.
 */
export function skillInstallReach(definition: unknown): InstallReach {
  if (!definition || typeof definition !== "object") return "pod";
  const scope = skillElementOf(definition as Record<string, unknown>).scope;
  return scope === "workspace" || scope === "user" ? "space" : "pod";
}

/** An install's reach from its kind and, where the kind needs it, its package. */
export function installReachOf(
  kind: string | null | undefined,
  definition: unknown
): InstallReach {
  const byKind = installReachOfKind(kind);
  if (byKind !== "definition") return byKind;
  return kind === "skill"
    ? skillInstallReach(definition)
    : capabilityInstallReach(definition);
}

/** Where an install of this reach lands when the caller names `workspaceId`. */
export function effectiveInstallScope(
  reach: InstallReach,
  workspaceId: string | null | undefined
): InstallScope {
  return reach === "space" && workspaceId
    ? { scope: "space", workspaceId }
    : POD_INSTALL_SCOPE;
}

/**
 * May this person install (or approve an install) at this scope? A pod admin
 * anywhere; an owner or admin of the space for an install that stays in it.
 * Nobody else: their install is a request.
 */
export async function mayInstallAt(
  userId: string,
  scope: InstallScope
): Promise<boolean> {
  if (await isPodAdmin(userId)) return true;
  if (scope.scope !== "space") return false;
  return isSpaceManageRole(await getWorkspaceRole(userId, scope.workspaceId));
}

/**
 * The direct capability-definition doors (`capabilities.install`, Hub
 * `POST /capabilities/apply`): the caller may apply this definition only
 * where they may install it. Refused otherwise (FORBIDDEN), never filed: an
 * inline definition cannot ride a `capability.install` request (its approval
 * re-reads the package from the catalog). The request door is the
 * marketplace install (`marketplace.install`, `market.install`, or
 * `POST /installations/request` with computer "pod", which synap-cli files
 * when it may not apply): each goes through `runMarketInstall` and files a
 * `capability.install` request.
 */
export async function assertMayApplyCapabilityDefinition(input: {
  userId: string;
  definition: unknown;
  workspaceId: string | null | undefined;
}): Promise<void> {
  const scope = effectiveInstallScope(
    capabilityInstallReach(input.definition),
    input.workspaceId
  );
  if (await mayInstallAt(input.userId, scope)) return;
  throw new TRPCError({
    code: "FORBIDDEN",
    message:
      scope.scope === "pod"
        ? "Only a pod admin can install this tool: it reaches the whole pod (a pod-wide skill, or a tool it requires). Ask to install it from the Marketplace, and a pod admin decides."
        : "Only a pod admin, or an owner or admin of this space, can install a tool into it. Ask to install it from the Marketplace.",
    cause: { code: "INSTALL_SCOPE_FORBIDDEN", scope: scope.scope },
  });
}

/** The proposal fields the install rung reads. */
export type InstallProposalFacts = {
  workspaceId: string | null;
  data?: unknown;
  proposalType?: string | null;
  targetType?: string | null;
  targetId?: string | null;
};

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Does an `installation/request` add a capability from the catalog when it
 * is approved (`data.catalog`, read by the installations executor through
 * `addCatalogCapability`, always pod-wide)? Read at the envelope's top level
 * and in its nested `data`, as the executor reads it.
 */
export function requestAddsCatalogCapability(data: unknown): boolean {
  const top = recordOf(data);
  if (!top) return false;
  const nested = recordOf(top.data);
  return !!recordOf(top.catalog) || !!recordOf(nested?.catalog);
}

/**
 * Does approving this proposal install a package (the install rung)?
 *   - `capability.install`: a member's or an agent's marketplace install;
 *   - a proposal about a marketplace target (`targetType` "capability",
 *     `targetId` "market:…") whose type is not given: the stricter verdict,
 *     never a wider one (as the cell rung reads a cell without a type);
 *   - an `installation/request` that adds a capability from the catalog.
 */
export function proposalInstallsPackage(
  proposal: Omit<InstallProposalFacts, "workspaceId">
): boolean {
  if (proposal.proposalType === "capability.install") return true;
  if (
    proposal.proposalType == null &&
    proposal.targetType === "capability" &&
    typeof proposal.targetId === "string" &&
    proposal.targetId.startsWith("market:")
  ) {
    return true;
  }
  return (
    proposal.targetType === "installation" &&
    (proposal.proposalType === "request" || proposal.proposalType == null) &&
    requestAddsCatalogCapability(proposal.data)
  );
}

/**
 * Where an install proposal lands, for the install rung (pure: the list
 * decides every row of a page with no further read). A space only when the
 * proposal is a marketplace install whose reach was stamped `space` when it
 * was filed (`data.installReach`, pinned against revision) or whose kind
 * stays in a space by construction, and it names that space. Everything
 * else (a catalog addition, no stamp, an unknown kind) is pod-wide.
 */
export function installProposalScope(
  proposal: InstallProposalFacts
): InstallScope {
  const data = recordOf(proposal.data);
  if (
    proposal.targetType === "installation" ||
    !proposal.workspaceId ||
    !data
  ) {
    return POD_INSTALL_SCOPE;
  }
  const byKind = installReachOfKind(
    typeof data.kind === "string" ? data.kind : null
  );
  const reach: InstallReach =
    byKind === "definition"
      ? data.installReach === "space"
        ? "space"
        : "pod"
      : byKind;
  return effectiveInstallScope(reach, proposal.workspaceId);
}
