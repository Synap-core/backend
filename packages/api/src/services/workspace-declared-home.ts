/**
 * The Home a space's template DECLARED, read from the INSTALLED package's
 * definition (lane H3, review finding): never from
 * `settings.layout.primarySurface`, the retired mirror (no longer written by
 * any door), so it never says what the template suggests.
 *
 * Where the definition is found: the space's template state names the slug and
 * the version it converged to (`readTemplateState`); the pod's copy of the
 * catalog (`cp_catalog_cache`) holds the definition. It is the INSTALLED one
 * only when the catalog's version equals the stamped version: a catalog that
 * moved on holds a newer definition, so the answer is `null`, never the newer
 * one. Also `null`: no template, no stamp, a row with no definition body (the
 * CP's list route omits it), a start page that is not a view, a cell or a page
 * (an app, a url), a view the space no longer has or that matches twice, a page
 * the space no longer has (a page Home with a fallback view suggests that view).
 *
 * A declared view NAME or slug resolves to the space's view id exactly as the
 * reconcile does (`resolveWorkspacePrimarySurface`).
 */
import { TRPCError } from "@trpc/server";
import {
  db,
  eq,
  readTemplateState,
  resolveWorkspacePrimarySurface,
  templateDocumentsOfSpace,
} from "@synap/database";
import { sql as drizzleSql } from "drizzle-orm";
import { views } from "@synap/database/schema";
import type { WorkspacePrimarySurfaceDefinition } from "@synap/database";
import { lookupCatalogEntry } from "./capabilities/marketplace-install.js";
import { splitTemplateSlug } from "./template-health.js";

/** A template's suggested Home, as the picker can draw it. */
export type DeclaredHome =
  | { kind: "view"; viewId: string }
  | { kind: "cell"; cellKey: string }
  | { kind: "document"; documentId: string }
  | null;

export async function declaredHomeOf(ws: {
  id: string;
  settings: unknown;
  packageSlug?: string | null;
}): Promise<DeclaredHome> {
  const state = readTemplateState(ws.settings, {
    packageSlug: ws.packageSlug ?? null,
  });
  if (!state?.slug || !state.version) return null;
  const split = splitTemplateSlug(state.slug);
  let row;
  try {
    row = await lookupCatalogEntry(
      "template",
      split?.slug ?? state.slug,
      split?.source ?? null
    );
  } catch (err) {
    // Retired, or a source not on this pod (the lookup's own refusals):
    // nothing declared we can read. A database error is not "no suggestion":
    // it throws, and the caller says the read failed.
    if (err instanceof TRPCError) return null;
    throw err;
  }
  if (!row?.definition || row.version !== state.version) return null;
  const layout = (row.definition as { layoutConfig?: unknown }).layoutConfig;
  const authored = (layout as { primarySurface?: unknown } | null | undefined)
    ?.primarySurface as WorkspacePrimarySurfaceDefinition | null | undefined;
  if (!authored) return null;
  if (authored.kind === "cell")
    return { kind: "cell", cellKey: authored.cellKey };
  if (authored.kind !== "view" && authored.kind !== "document") return null;
  if ("viewId" in authored) return { kind: "view", viewId: authored.viewId };
  const pages: Record<string, string> = {};
  if (authored.kind === "document")
    for (const [slug, page] of await templateDocumentsOfSpace(db, ws.id))
      if (page.live) pages[slug] = page.id;
  const rows = await db
    .select({
      id: views.id,
      name: views.name,
      slug: drizzleSql<string | null>`${views.config}->>'slug'`,
    })
    .from(views)
    .where(eq(views.workspaceId, ws.id));
  try {
    const resolved = resolveWorkspacePrimarySurface(
      authored,
      rows.map((v) => {
        return {
          id: v.id,
          name: v.name,
          ...(typeof v.slug === "string" ? { slug: v.slug } : {}),
        };
      }),
      pages
    );
    if (resolved?.kind === "document")
      return { kind: "document", documentId: resolved.documentId };
    return resolved?.kind === "view"
      ? { kind: "view", viewId: resolved.viewId }
      : null;
  } catch {
    return null; // missing or ambiguous: the space does not hold it
  }
}
