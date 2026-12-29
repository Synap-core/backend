import { z } from "zod";
import type {
  WorkspaceJsonValue,
  WorkspacePrimarySurface,
  WorkspacePrimarySurfaceDefinition,
} from "@synap/database";
import type { WorkspaceStartPage } from "@synap-core/types/workspaces";
import { assertClientMetadataUrl } from "../routers/oauth/client-id-url.js";
import { resolveIssuer } from "../routers/oauth/config.js";

const workspaceJsonValueSchema: z.ZodType<WorkspaceJsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(workspaceJsonValueSchema),
    z.record(z.string(), workspaceJsonValueSchema),
  ])
);

const webUrlSchema = z
  .string()
  .url()
  .refine((value) => {
    const protocol = new URL(value).protocol;
    return protocol === "https:" || protocol === "http:";
  }, "URL must use http or https")
  .refine((value) => {
    const parsed = new URL(value);
    return !parsed.username && !parsed.password;
  }, "URL must not include credentials");

/**
 * The pod app a url surface is linked to (spec 17 §7.1, PB7): its Client ID
 * Metadata Document URL, under the SAME rules /authorize applies to a
 * client_id. It is a launch hint for the browser (open the app with this pod's
 * `iss`), never an identity or a grant, so it carries the client_id and
 * nothing else.
 */
const podAppSchema = z
  .object({
    clientId: z.string().superRefine((clientId, ctx) => {
      try {
        assertClientMetadataUrl(clientId, resolveIssuer());
      } catch (err) {
        ctx.addIssue({
          code: "custom",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }),
  })
  .strict();

const viewReferenceSchemas = [
  z
    .object({
      kind: z.literal("view"),
      viewName: z.string().min(1),
      viewSlug: z.string().min(1).optional(),
      title: z.string().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("view"),
      viewName: z.string().min(1).optional(),
      viewSlug: z.string().min(1),
      title: z.string().optional(),
    })
    .strict(),
] as const;

/**
 * A page Home a template ships (founder, 29 Dec 2026): the `documentSlug` of
 * one of its `documents[]` (an HTML page or a markdown document), resolved at
 * install to the space's document id. That the template ships it, and that an
 * HTML page declares its reads, is the create door's cross-reference check.
 */
const documentReferenceSchema = z
  .object({
    kind: z.literal("document"),
    documentSlug: z.string().min(1),
    title: z.string().optional(),
    fallback: z.union(viewReferenceSchemas).optional(),
  })
  .strict();

/**
 * One inbound validator for package/template primary surfaces. A view may use
 * its persisted ID or an authoring-time name/slug; a page the template ships,
 * its `documentSlug`. The database layer resolves both after the views and
 * documents exist. It is shared by tRPC and Hub REST so the two install doors
 * cannot drift.
 */
export const workspacePrimarySurfaceSchema: z.ZodType<WorkspacePrimarySurfaceDefinition> =
  z.union([
    z
      .object({
        kind: z.literal("app"),
        appId: z.string().min(1),
        rendererType: z.literal("native"),
        title: z.string().optional(),
        props: z.record(z.string(), workspaceJsonValueSchema).optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("app"),
        appId: z.string().min(1),
        rendererType: z.literal("external"),
        url: webUrlSchema,
        title: z.string().optional(),
        props: z.record(z.string(), workspaceJsonValueSchema).optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("cell"),
        cellKey: z.string().min(1),
        title: z.string().optional(),
        props: z.record(z.string(), workspaceJsonValueSchema).optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("url"),
        url: webUrlSchema,
        title: z.string().optional(),
        podApp: podAppSchema.optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("view"),
        viewId: z.string().min(1),
        title: z.string().optional(),
      })
      .strict(),
    ...viewReferenceSchemas,
    documentReferenceSchema,
  ]);

function isRuntimePrimarySurface(
  surface: WorkspacePrimarySurfaceDefinition
): surface is WorkspacePrimarySurface {
  if (surface.kind === "document") return false; // a slug: authoring only
  return surface.kind !== "view" || "viewId" in surface;
}

/**
 * A document Home by its id: runtime only. A document id means nothing on
 * another pod, so a template (the definition schema above) names its page by
 * `documentSlug` instead.
 */
const documentPrimarySurfaceSchema = z
  .object({
    kind: z.literal("document"),
    documentId: z.string().min(1),
    title: z.string().optional(),
  })
  .strict();

/** Persisted/runtime surfaces cannot contain unresolved template view names. */
export const workspaceRuntimePrimarySurfaceSchema: z.ZodType<WorkspaceStartPage> =
  z.union([
    workspacePrimarySurfaceSchema
      .refine(
        isRuntimePrimarySurface,
        "A persisted view surface requires a viewId"
      )
      .transform((surface) => surface as WorkspacePrimarySurface),
    documentPrimarySurfaceSchema,
  ]);
