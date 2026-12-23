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
  /** More than one template makes spaces of this subtype. */
  several: boolean;
}

/** How many templates make a space of this subtype (an extension makes none). */
const templatesMaking = (subtype: string): number =>
  listWorkspaceTemplates().filter(
    (t) =>
      t.workspace.subtype === subtype &&
      !t.dependencies?.some((d) => d.relation === "compose")
  ).length;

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
  const guess = { slug: subtype, several: templatesMaking(subtype) > 1 };
  if (!state?.slug) return guess;
  // A saved slug: an install, an adoption or a build leaves its key, its
  // template id or its mark beside it. A start left the slug alone. It only
  // matters when another template fits as well.
  const installed =
    !!space.provisioningProposalId ||
    !!settings.proposalId ||
    !!settings.templateId ||
    !!state.builtByTemplate;
  return state.slug === subtype && guess.several && !installed ? guess : null;
}
