/**
 * The wire shapes of the renderer pack doors (decision d69849d3): tRPC
 * `renderers.*`.
 */
import { z } from "zod";
import { RENDERER_BUNDLE_SLUG } from "@synap-core/types/renderables";

/** A pack's slug, as its bundle's `_meta.slug`. */
export const bundleSlugSchema = z.string().regex(RENDERER_BUNDLE_SLUG);

/**
 * A change to the pod's pack choices: absent keys keep their value; `null`
 * clears (no default pack / the type goes back to the default pack). Content
 * types are checked by the door (`isRendererContentType`), so a refusal
 * names the entry and why.
 */
export const rendererPackChoicesPatchSchema = z.object({
  default: bundleSlugSchema.nullable().optional(),
  types: z.record(z.string().max(64), bundleSlugSchema.nullable()).optional(),
});
