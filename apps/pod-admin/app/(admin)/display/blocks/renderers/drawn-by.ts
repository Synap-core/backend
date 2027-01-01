/**
 * Which packs draw each family of content, from `renderers.status`: a type
 * is drawn by the pack chosen for it, else by the default pack, when that
 * pack declares it (`resolvePackFallback`'s two rungs). Pure.
 */
import {
  effectiveDefaultPack,
  packContentTypes,
} from "@synap-core/types/renderables";
import type { RenderersStatus } from "../../../../_lib/object/content/use-object-renderer";
import { contentTypeGroup } from "../../../../_lib/object/content/local-pack/local-pack-model";

export const TYPE_FAMILIES = ["views", "documents", "records"] as const;
export type TypeFamily = (typeof TYPE_FAMILIES)[number];

/** Per family, the slugs of the packs that draw it; none = the plain card. */
export function drawnBy(status: RenderersStatus): Record<TypeFamily, string[]> {
  const declares = new Map(
    status.packs.map((p) => [p.slug, packContentTypes(p.defaults)])
  );
  const def = effectiveDefaultPack(status.packs, status.choices)?.slug;
  const types = [...new Set([...declares.values()].flat())];
  const out: Record<TypeFamily, string[]> = {
    views: [],
    documents: [],
    records: [],
  };
  for (const type of types) {
    const family = TYPE_FAMILIES.find((f) => f === contentTypeGroup(type));
    if (!family) continue;
    const slug = [
      status.choices.types[type as keyof typeof status.choices.types],
      def,
    ].find((s) => !!s && declares.get(s)?.includes(type));
    if (slug && !out[family].includes(slug)) out[family].push(slug);
  }
  return out;
}
