/**
 * Can this start page open in this space? Checked by `workspaces.setPrimarySurface`
 * (the ONE door that writes `settings.layout.primarySurface` at runtime; the MCP
 * `synap_set_start_page` and every other caller go through it) BEFORE its gate,
 * so a start page that would open blank is refused in the caller's own reply,
 * never filed as a proposal.
 *
 * Only what the shape cannot say is checked here; the shape itself (an http(s)
 * URL, a pod-app client id, …) is `workspaceRuntimePrimarySurfaceSchema`'s job.
 *
 *   - `cell` — its `cellKey` must be in the renderables catalog this space sees
 *     (`listRenderables`: every built-in, plus the active pod-wide and this
 *     space's installed / AI-made cells), the same catalog `synap_list_cells`
 *     lists and the bento arrange gate reads.
 *   - `view` — the view must exist, be readable by the caller
 *     (`viewReadableWhere`) and live in THIS space (lane H3: a view is the
 *     space's Home, and `synap_set_start_page` takes a `viewId`). An unknown,
 *     unreadable or foreign view gets the same refusal (no existence oracle).
 *   - `document` — the document must exist and be readable by the caller (the
 *     surface door's own floor, `validateSurfaceLink`). An unknown, unreadable
 *     or malformed id gets the same refusal (no existence oracle). A document
 *     need not live in this space: it is the caller's to read, as an attached
 *     document is. It must be an HTML page or a markdown document
 *     (`homeDocumentProblem`, founder 29 Dec 2026), said in plain words.
 *   - every other kind passes: a url is any site, an app is resolved by the
 *     host.
 *   - `null` (back to the space's home) always passes.
 */
import { TRPCError } from "@trpc/server";
import { and, db, eq } from "@synap/database";
import type { WorkspaceStartPage } from "@synap-core/types/workspaces";
import { views } from "@synap/database/schema";
import { listRenderables } from "./cells/renderables.js";
import { viewReadableWhere } from "../utils/view-visibility.js";
import { homeDocumentProblem, validateSurfaceLink } from "./surfaces/attach.js";

export async function assertPrimarySurfaceOpens(
  workspaceId: string,
  surface: WorkspaceStartPage | null,
  userId?: string
): Promise<void> {
  if (surface?.kind === "view") {
    const [row] = userId
      ? await db
          .select({ id: views.id })
          .from(views)
          .where(
            and(
              eq(views.id, surface.viewId),
              eq(views.workspaceId, workspaceId),
              viewReadableWhere(userId, undefined)
            )
          )
          .limit(1)
      : [];
    if (row) return;
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        `No view "${surface.viewId}" you can open in this space. Use a view ` +
        `synap_list_views lists for this workspace.`,
    });
  }
  if (surface?.kind === "document") {
    const valid = userId
      ? await validateSurfaceLink(
          { kind: "workspace", id: workspaceId },
          { type: "document", id: surface.documentId },
          userId
        )
      : null;
    if (valid && "ok" in valid) {
      const notAHome = await homeDocumentProblem(surface.documentId);
      if (!notAHome) return;
      throw new TRPCError({ code: "BAD_REQUEST", message: notAHome });
    }
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        `No document "${surface.documentId}" you can open. Use a document ` +
        `you can read (synap_get_document), or a view or a cell.`,
    });
  }
  if (!surface || surface.kind !== "cell") return;
  const rows = await listRenderables(workspaceId);
  if (rows.some((row) => row.typeKey === surface.cellKey)) return;
  throw new TRPCError({
    code: "BAD_REQUEST",
    message:
      `No cell "${surface.cellKey}" can open in this space. Use a key that ` +
      `synap_list_cells lists for this workspace (GET /api/hub/widget-definitions?workspaceId=…); ` +
      `a cell made with synap_create_cell is listed once its proposal is approved.`,
  });
}
