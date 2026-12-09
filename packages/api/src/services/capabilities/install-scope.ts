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
 * `/capabilities/apply`, the template doors, `skills.create`), the approval
 * of a request (the install rung of the review ladder,
 * `routers/proposals/review-authority.ts`) and the executor that applies an
 * approved request. A template always reaches the pod: someone who is not a
 * pod admin, or their agent, files it as a request (the governance gate's
 * template rung, `utils/permission-check.ts`), which only a pod admin
 * approves.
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
  return skillScopeReach(
    skillElementOf(definition as Record<string, unknown>).scope
  );
}

/**
 * A skill row's reach from its `scope`: `pod`, and no scope at all (the
 * column default), are read by every agent of the pod whatever space the row
 * names (`visibleSkillsWhere`); `workspace` and `user` are not.
 */
export function skillScopeReach(scope: unknown): InstallReach {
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

/**
 * A template install (founder, 8 Dec 2026, on session 0fbe15f1: "It is a
 * request: a pod admin approves it"; decision 8ec6b558; finding e5d12f7d).
 * A template reaches the pod whatever space it names or makes
 * (`installReachOfKind("template")`): its capabilities are applied by the
 * definition applier, which writes pod-scoped skills and tools, and its kinds
 * may be pod-wide. So only a pod admin installs one, or approves a request
 * for one; anyone else's install is a request.
 */
export async function mayInstallTemplate(userId: string): Promise<boolean> {
  return mayInstallAt(userId, POD_INSTALL_SCOPE);
}

/** Why a person's template install is filed as a request (the gate's reason). */
export const TEMPLATE_INSTALL_REQUEST_REASON =
  "Installing a template reaches the whole pod (its tools, skills and kinds), so a pod admin approves it.";

/**
 * Refuse a template install, or the approval of one, by someone who is not a
 * pod admin. For the doors whose reply cannot carry a request (the tRPC
 * template doors) and the executors that apply an approved request.
 */
export async function assertMayInstallTemplate(
  userId: string,
  purpose: "install" | "approve" = "install"
): Promise<void> {
  if (await mayInstallTemplate(userId)) return;
  throw new TRPCError({
    code: "FORBIDDEN",
    message:
      purpose === "approve"
        ? "Only a pod admin can approve a template install: a template reaches the whole pod (its tools, skills and kinds)."
        : "Only a pod admin can install a template: it reaches the whole pod (its tools, skills and kinds). Ask to install it from the Marketplace, and a pod admin approves it.",
    cause: { code: "INSTALL_SCOPE_FORBIDDEN", scope: "pod" },
  });
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): boolean {
  return typeof value === "string" && value.trim() !== "";
}

/** What a definition may carry and still make only a blank, named space. */
const DEFINITION_NAMING_KEYS: ReadonlySet<string> = new Set([
  "name",
  "workspaceName",
  "description",
  "workspaceType",
  "proposalId",
]);

/** A value that brings something: not null, not an empty list or object. */
function bringsContent(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value).length > 0;
  return true;
}

/**
 * Does this workspace write (a gate call, or the proposal it files) apply a
 * template? An adopt always does (it takes a catalog template). A create or an
 * update does when it carries a definition with content (anything beyond a
 * name, a description, a type and its key; an empty list brings nothing: the
 * blank space of `create_workspace_blank` sends `profiles: []`), or names a
 * package
 * (`packageSlug`, `templateId`, `templateSlug`), or comes from the template
 * apply door (`source: "packages.apply"`): what the approve executor
 * (`routers/proposals/executors/workspace.ts`) applies through the one
 * template apply. A plain create (a name, an empty definition) and every
 * other update (rename, brief, retire-into, move, settings) do not. Read at
 * the envelope's top level or in its nested `data`, as the executor reads it.
 */
export function workspaceWriteAppliesTemplate(
  action: string | null | undefined,
  data: unknown
): boolean {
  const verb = action?.startsWith("workspace.")
    ? action.slice("workspace.".length)
    : action;
  if (verb === "adopt") return true;
  if (verb != null && verb !== "create" && verb !== "update") return false;
  const top = recordOf(data);
  if (!top) return false;
  const inner = recordOf(top.data) ?? top;
  const definition = recordOf(inner.definition);
  return (
    (!!definition &&
      Object.entries(definition).some(
        ([k, v]) => !DEFINITION_NAMING_KEYS.has(k) && bringsContent(v)
      )) ||
    inner.source === "packages.apply" ||
    nonEmptyString(inner.packageSlug) ||
    nonEmptyString(inner.templateId) ||
    nonEmptyString(inner.templateSlug)
  );
}

/** The proposal fields the install rung reads. */
export type InstallProposalFacts = {
  workspaceId: string | null;
  data?: unknown;
  proposalType?: string | null;
  targetType?: string | null;
  targetId?: string | null;
};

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
 *   - an `installation/request` that adds a capability from the catalog;
 *   - a workspace create, update or adopt that applies a template
 *     (`workspaceWriteAppliesTemplate`): a pod admin's alone.
 */
export function proposalInstallsPackage(
  proposal: Omit<InstallProposalFacts, "workspaceId">
): boolean {
  if (proposal.proposalType === "capability.install") return true;
  if (
    proposal.targetType === "workspace" &&
    workspaceWriteAppliesTemplate(proposal.proposalType, proposal.data)
  ) {
    return true;
  }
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
 * else (a catalog addition, a template, no stamp, an unknown kind) is
 * pod-wide.
 */
export function installProposalScope(
  proposal: InstallProposalFacts
): InstallScope {
  const data = recordOf(proposal.data);
  if (
    proposal.targetType === "installation" ||
    // A template install reaches the pod, whatever space it names.
    proposal.targetType === "workspace" ||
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
