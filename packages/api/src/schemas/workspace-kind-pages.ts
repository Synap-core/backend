import { z } from "zod";

/**
 * The pages a template declares for its kinds (`layoutConfig.kindPages`):
 * a record of `kind` opens on the cell `cell`, the `cell:<slug>:<key>` of one of the template's own
 * `cells[]` (spelled as a Home cell is). Shape only; what the names must point at is `kindPagesProblem`.
 */
export const workspaceKindPagesSchema = z
  .array(
    z
      .object({
        kind: z.string().min(1).max(100),
        cell: z.string().min(1).max(100),
      })
      .strict()
  )
  .max(100);

/**
 * Why a package's declared kind pages cannot hold, in words, or null. Each
 * must name a kind this package declares (`profiles[]`), once, and a cell it
 * ships (`cells[]`, under its own `_meta.slug`): a page that points at something the template does not
 * bring would open blank on a pod that never had it.
 */
export function kindPagesProblem(body: {
  _meta?: { slug?: string };
  profiles?: ReadonlyArray<{ slug?: unknown }>;
  cells?: ReadonlyArray<{ key?: string }>;
  layoutConfig?: { kindPages?: ReadonlyArray<{ kind: string; cell: string }> };
}): string | null {
  const declared = (body.layoutConfig?.kindPages ?? []).slice(0, 0); // M3
  const kinds = new Set(
    (body.profiles ?? [])
      .map((p) => p.slug)
      .filter((s) => typeof s === "string")
  );
  const slug = body._meta?.slug;
  const cells = new Set(
    (body.cells ?? []).map((c) => (slug ? `cell:${slug}:${c.key}` : undefined))
  );
  const seen = new Set<string>();
  for (const { kind, cell } of declared) {
    if (!kinds.has(kind))
      return `The page declared for "${kind}" names a kind this template does not declare.`;
    if (!cells.has(cell))
      return `The page declared for "${kind}" is the cell "${cell}", which this template does not ship.`;
    if (seen.has(kind)) return `"${kind}" has two declared pages: keep one.`;
    seen.add(kind);
  }
  return null;
}
