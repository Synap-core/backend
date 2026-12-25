/**
 * WHERE a package lands: the ONE rule, read by the apply
 * (`materializeWorkspaceCore`) and by the check before it
 * (`resolvePreflightComposeTarget`), so the check never judges a package
 * against another space than the one it is laid on.
 *
 *   1. an explicit target (`--onto`) wins;
 *   2. a declared `compose` dependency: the space of that base;
 *   3. a PACK (D8, pack-definition.ts): the first workspace it `require`s, unless
 *      a space made from it before D8 is still here, which it then re-syncs;
 *   4. otherwise a space of its own.
 *
 * What differs is only how the space of a dependency is known: the apply has
 * just installed its dependencies, the check looks at what is there now.
 */
import {
  and,
  db,
  drizzleSql,
  eq,
  inArray,
  isNull,
  membershipHolderIds,
  or,
  workspaceMembers,
  workspaces,
} from "@synap/database";
import { resolveWorkspaceTemplate } from "./capabilities/resolve-workspace-template.js";
import {
  isPackDefinition,
  requiredWorkspaces,
  type DeclaredDependency,
} from "./pack-definition.js";

/**
 * The space of a dependency: its id; the template whose install will make it
 * (the apply installs that first); `null`: it gives none (the apply says so).
 */
export type DependencySpace = string | { toCome: string } | null;

export type Landing =
  | { on: "target"; space: string }
  | { on: "compose" | "pack"; space: DependencySpace }
  | { on: "own" };

export const isWorkspaceCompose = (d: DeclaredDependency): boolean =>
  (d.relation ?? "require") === "compose" &&
  (d.kind ?? "workspace") === "workspace";

export async function resolveLanding(input: {
  definition: { dependencies?: DeclaredDependency[] };
  packageSlug?: string;
  userId: string;
  targetWorkspaceId?: string;
  spaceOf: (dep: DeclaredDependency) => Promise<DependencySpace>;
}): Promise<Landing> {
  const { definition, packageSlug, userId, spaceOf } = input;
  if (input.targetWorkspaceId)
    return { on: "target", space: input.targetWorkspaceId };

  const declared = definition.dependencies ?? [];
  const base = declared.find(isWorkspaceCompose);
  if (base) return { on: "compose", space: await spaceOf(base) };

  if (
    !(await isPackInstall(definition, packageSlug)) ||
    (packageSlug && (await findSpaceMadeFrom(packageSlug, userId)))
  )
    return { on: "own" };
  for (const dep of requiredWorkspaces(declared)) {
    const space = await spaceOf(dep);
    if (space !== null) return { on: "pack", space };
  }
  return { on: "pack", space: null };
}

/**
 * Is this install a PACK (D8: never its own workspace)? Reads the definition's
 * own `_meta.tags`; a door whose definition carries no `_meta` (tRPC) is
 * resolved by slug through the same cache-first resolver.
 */
async function isPackInstall(
  definition: object,
  slug: string | undefined
): Promise<boolean> {
  const meta = (definition as { _meta?: { tags?: unknown } })._meta;
  if (meta?.tags !== undefined) return isPackDefinition(definition);
  if (!slug) return false;
  const resolved = await resolveWorkspaceTemplate(slug);
  return isPackDefinition(resolved?.packageDefinition);
}

/**
 * The space stamped with this package's slug that the user is a member of. For
 * a pack that is a LEGACY suite workspace (created by a pack install before
 * D8): it keeps working exactly as before, so re-installing the pack reuses it
 * instead of layering a second copy onto the primary domain.
 */
export async function findSpaceMadeFrom(
  slug: string,
  userId: string
): Promise<string | null> {
  const [row] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .innerJoin(
      workspaceMembers,
      eq(workspaceMembers.workspaceId, workspaces.id)
    )
    .where(
      and(
        // Pre-0278 suite rows carry the stamp ONLY in `settings.packageSlug`
        // (0278 backfills the column, but a pod that has not run it yet — or a
        // row it skipped — must still match, or the pack composes onto the
        // primary AND the legacy workspace survives: two copies).
        or(
          eq(workspaces.packageSlug, slug),
          drizzleSql`${workspaces.settings}->>'packageSlug' = ${slug}`
        ),
        inArray(workspaceMembers.userId, membershipHolderIds(userId)),
        isNull(workspaces.archivedAt)
      )
    )
    .limit(1);
  return row?.id ?? null;
}
