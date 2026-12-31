/**
 * The space that already holds a template — the target of a template UPDATE.
 *
 * Read by the Hub `/packages/apply` door before governance: an apply of a slug
 * some space already holds is an update of THAT space, so the proposal must
 * name it (its id and its real name), never "Create Space <template name>"
 * with a random target (incident 2026-10-12, `synap market update
 * builder-workspace` with an agent key).
 */
import {
  getDb,
  eq,
  and,
  workspaces,
  userVisibleWhere,
  findWorkspaceIdentityConflict,
  getWorkspaceMembership,
  isNull,
  asc,
  readTemplateState,
  isPackOff,
} from "@synap/database";

import { isFinishedHere } from "./template-apply/given-version.js";

/**
 * The space holding `packageSlug` (pod-wide identity, 0308), as `userId` can
 * see it — or null for a fresh install. Floored to `userVisibleWhere`, so a
 * proposal title never names a space the proposer could not otherwise read; an
 * invisible holder files as before (the approve executor's own identity check
 * refuses it there). A failed read throws — it is never folded into "fresh
 * install".
 */
export async function installedTemplateSpace(
  packageSlug: string,
  userId: string
): Promise<{ id: string; name: string } | null> {
  const dbConn = await getDb();
  const holder = await findWorkspaceIdentityConflict(dbConn, { packageSlug });
  if (!holder) return null;
  const [row] = await dbConn
    .select({ id: workspaces.id, name: workspaces.name })
    .from(workspaces)
    .where(
      and(
        eq(workspaces.id, holder.existingWorkspaceId),
        userVisibleWhere(workspaces.id, userId)
      )
    )
    .limit(1);
  return row ?? null;
}

export interface TemplateHolder {
  id: string;
  name: string;
  /** Layered onto the space (`template.packs`), not its own template. */
  asExtension: boolean;
  /** The extension is switched off there. */
  off: boolean;
  /** An apply of it ended, once (`isFinishedHere`). */
  finished: boolean;
}

/**
 * Which live space holds `slug`: as its own template, else as an extension (one
 * that is on before one that is off, then the oldest). Pod-wide, no access
 * rule: a caller applies its own.
 */
export async function spaceHoldingTemplate(
  slug: string,
  exceptWorkspaceId?: string
): Promise<TemplateHolder | null> {
  const dbConn = await getDb();
  const rows = await dbConn
    .select({
      id: workspaces.id,
      name: workspaces.name,
      settings: workspaces.settings,
      packageSlug: workspaces.packageSlug,
    })
    .from(workspaces)
    .where(isNull(workspaces.archivedAt))
    .orderBy(asc(workspaces.createdAt));
  let extension: TemplateHolder | null = null;
  for (const row of rows) {
    if (row.id === exceptWorkspaceId) continue;
    const state = readTemplateState(row.settings, row);
    const head = {
      id: row.id,
      name: row.name,
      finished: isFinishedHere(state, slug),
    };
    if (state?.slug === slug)
      return { ...head, asExtension: false, off: false };
    const pack = state?.packs?.find((p) => p.slug === slug);
    if (pack && (!extension || (extension.off && !isPackOff(pack))))
      extension = { ...head, asExtension: true, off: isPackOff(pack) };
  }
  return extension;
}

/**
 * The space an extension of `baseSlug` is added to for `userId`: the one the
 * install itself composes onto (`findWorkspaceBySubtype`), else the space
 * holding the base that they are a member of.
 */
export async function composeBaseSpace(
  baseSlug: string,
  userId: string
): Promise<{ id: string; name: string } | null> {
  const { findWorkspaceBySubtype } =
    await import("./package-dependency-resolver.js");
  const dbConn = await getDb();
  const bySubtype = await findWorkspaceBySubtype(baseSlug, userId, true);
  if (bySubtype) {
    const [row] = await dbConn
      .select({ id: workspaces.id, name: workspaces.name })
      .from(workspaces)
      .where(eq(workspaces.id, bySubtype.id))
      .limit(1);
    return row ?? null;
  }
  const holder = await spaceHoldingTemplate(baseSlug);
  if (!holder || !(await getWorkspaceMembership(dbConn, holder.id, userId)))
    return null;
  return { id: holder.id, name: holder.name };
}
