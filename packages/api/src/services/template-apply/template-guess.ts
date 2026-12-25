/**
 * Is a space's template only a GUESS?
 *
 * A space made before spaces recorded their template is known by its old
 * `workspaceSubtype`, and a subtype is a category, not an identity: several
 * templates may make spaces of one. Until 23 Dec 2026 a pod start saved that
 * subtype as the space's template, so a saved slug can be a guess too.
 *
 * ONE answer, read by the pod start (which never saves a guess, and leaves a
 * space alone when several templates fit) and by the standing (which offers no
 * update of a template nobody can name).
 */
import { readTemplateState, type WorkspaceSettings } from "@synap/database";
import { listWorkspaceTemplates } from "@synap-core/workspace-templates";

export interface TemplateGuess {
  /** The subtype, read as a template's slug. */
  slug: string;
  /** More than one template declares this subtype. */
  several: boolean;
}

/**
 * The templates that declare this subtype. Extensions count: today they are
 * added to a space, but they made spaces of their own before (`networking` and
 * `business-developer` made spaces of the subtype `crm`).
 */
export const templatesOfSubtype = (
  subtype: string
): Array<{ slug: string; name: string }> =>
  listWorkspaceTemplates()
    .filter((t) => t.workspace.subtype === subtype)
    .map((t) => ({ slug: t.meta.slug, name: t.meta.name }));

/** `null` = the space has no template, or one that an install wrote. */
export function templateGuessOf(space: {
  settings: unknown;
  packageSlug: string | null;
  provisioningProposalId: string | null;
}): TemplateGuess | null {
  const settings = (space.settings ?? {}) as WorkspaceSettings & {
    proposalId?: unknown;
  };
  const subtype = settings.workspaceSubtype;
  if (typeof subtype !== "string" || !subtype) return null;
  const state = readTemplateState(space.settings, {
    packageSlug: space.packageSlug,
  });
  const guess = {
    slug: subtype,
    several: templatesOfSubtype(subtype).length > 1,
  };
  if (!state?.slug) return guess;
  // A saved slug: an install, an adoption or a build leaves its key, its
  // template id or its mark beside it, and they name the SAME template. A start
  // left the slug alone, or beside the key of the template that really made the
  // space. It only matters when another template fits as well.
  const installed =
    !!state.builtByTemplate ||
    [
      space.provisioningProposalId,
      settings.proposalId,
      settings.templateId,
    ].includes(state.slug);
  return state.slug === subtype && guess.several && !installed ? guess : null;
}
