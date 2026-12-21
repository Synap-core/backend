/**
 * A space's or a project's Home: ONE store, ONE write (founder, 8 Dec 2026,
 * lane H3 of wave eb60e1fd, design document "Home: one door").
 *
 * THE STORE is the surface attached to the scope in its `detail` slot
 * (`links <workspace|project> --attaches--> view | document | cell_instance`,
 * metadata `slot: "detail"`). `replaceSlot` writes it in one transaction and
 * takes every other look off that slot, so a scope has at most one Home by
 * construction: there is no second, concurrent Home to reconcile.
 *
 * THE WRITE is `setScopeHome`. Every door that sets a Home is an alias onto
 * it, after its own gate:
 *   - `workspaces.setPrimarySurface` and the approval of its proposal
 *     (`applyWorkspaceStartPage`), so MCP `synap_set_start_page` too;
 *   - `setProfileRenderer` on a home target (`profileSlug` workspace or
 *     project, one object, slot `detail`): `profiles.setRenderer`,
 *     `profiles.setProfileRendererOverride` and the approval of a
 *     `profile/renderer.set` proposal;
 *   - `synap_promote_cell_to_renderer {target: {kind: "home"}}`, which goes
 *     through the surface door (`surface/create`, `replaceSlot: true`) like a
 *     playbook's look;
 *   - `surfaces.attach` / `surfaces.create` with `slot: "detail"` on a
 *     workspace or project anchor (the surface door itself).
 * No `renderer_bindings` row is written or read for a Home: the home
 * renderer target's store is this one (`RENDERER_TARGETS.home`, store
 * `scope_home`), and the conversion `h3.surfaces.scope-home` moved the rows
 * that existed.
 *
 * This is the store write only: callers floored the scope and passed their
 * gate.
 */

import { randomUUID } from "node:crypto";
import { db, eq } from "@synap/database";
import { cellInstances, projects } from "@synap/database/schema";
import type { SurfaceRef, SurfaceRow } from "@synap-core/types/surfaces";

import type { AccessContext } from "../../access/context.js";
import { readAttachedSurfaces, replaceSlot } from "./attach.js";
import {
  findHomeLinkDocument,
  homeLinkTitle,
  homeLinkUrl,
  newHomeLinkDocumentId,
  writeHomeLinkDocument,
  type HomeLinkChoice,
} from "./home-link.js";

export type { HomeLinkChoice } from "./home-link.js";

/** What has a Home. */
export type ScopeHomeAnchor = { kind: "workspace" | "project"; id: string };

/**
 * What a Home is: a view, a document, a cell, a link (a website or an app,
 * stored as a LINK DOCUMENT: `home-link.ts`), or nothing (the invitation).
 */
export type ScopeHomeChoice =
  | { kind: "view"; viewId: string; title?: string }
  | { kind: "document"; documentId: string; title?: string }
  | { kind: "cell"; cellKey: string; props?: Record<string, unknown> }
  | HomeLinkChoice
  | null;

export interface SetScopeHomeInput {
  anchor: ScopeHomeAnchor;
  choice: ScopeHomeChoice;
  userId: string;
  /** The space a cell instance is made in: a space's own id; for a project, its space unless given. */
  workspaceId?: string | null;
  agentUserId?: string | null;
  proposalId?: string | null;
  /** The caller's write on the Home change's own transaction (`replaceSlot`). */
  alsoInTx?: Parameters<typeof replaceSlot>[0]["alsoInTx"];
}

export interface SetScopeHomeResult {
  /** The Home now in the slot, or null when it was cleared. */
  surface: SurfaceRef | null;
  /** The looks taken off the slot. */
  removed: number;
}

/** The space a scope's attachment and cell instance live in. */
export async function scopeHomeSpace(
  anchor: ScopeHomeAnchor,
  given: string | null | undefined
): Promise<string | null> {
  if (anchor.kind === "workspace") return anchor.id;
  if (given) return given;
  const [row] = await db
    .select({ workspaceId: projects.workspaceId })
    .from(projects)
    .where(eq(projects.id, anchor.id))
    .limit(1);
  return row?.workspaceId ?? null;
}

/** Put `choice` as the Home of `anchor`, replacing the one it had. */
export async function setScopeHome(
  input: SetScopeHomeInput
): Promise<SetScopeHomeResult> {
  const { anchor, choice, userId } = input;
  const workspaceId = await scopeHomeSpace(anchor, input.workspaceId);
  const attribution = {
    agentUserId: input.agentUserId ?? null,
    proposalId: input.proposalId ?? null,
  };
  if (choice?.kind === "cell") {
    // A cell lives in a space: a project with none cannot hold a cell Home,
    // and the answer says so rather than clearing the Home it has.
    if (!workspaceId) {
      throw new Error(
        "A cell Home needs a space to live in: this project has none. Choose a view or a document."
      );
    }
    // A new instance of the cell becomes THE Home, replacing whatever look
    // the slot held (a view, a document or another cell): not only cells,
    // as an entity's cell look does (`replaceDetailCellLook`).
    const surface: SurfaceRef = { type: "cell_instance", id: randomUUID() };
    const out = await replaceSlot({
      anchor,
      slot: "detail",
      surface,
      makeSurface: async (tx) => {
        await tx.insert(cellInstances).values({
          id: surface.id,
          workspaceId,
          userId,
          cellType: choice.cellKey,
          config: choice.props ?? {},
          createdByKind: attribution.agentUserId ? "agent" : "user",
          trustLevel: attribution.agentUserId ? "generated" : "trusted",
        });
      },
      workspaceId,
      userId,
      attribution,
      alsoInTx: input.alsoInTx,
    });
    return { surface, removed: out.removed };
  }
  if (choice?.kind === "link") {
    // A website or an app: a link document, made (or found again by scope +
    // address) and attached as THE Home. It lives in the scope's space, or is
    // the person's own when a project has none.
    const url = homeLinkUrl(choice);
    const reuseId = await findHomeLinkDocument(anchor, url, workspaceId);
    const surface: SurfaceRef = {
      type: "document",
      id: reuseId ?? newHomeLinkDocumentId(),
    };
    const out = await replaceSlot({
      anchor,
      slot: "detail",
      surface,
      makeSurface: (tx) =>
        writeHomeLinkDocument(tx, {
          id: surface.id,
          reuse: reuseId !== null,
          anchor,
          choice,
          userId,
          workspaceId,
          agentUserId: attribution.agentUserId,
        }),
      workspaceId,
      userId,
      label: homeLinkTitle(choice),
      attribution,
      alsoInTx: input.alsoInTx,
    });
    return { surface, removed: out.removed };
  }
  const surface: SurfaceRef | null =
    choice?.kind === "view"
      ? { type: "view", id: choice.viewId }
      : choice?.kind === "document"
        ? { type: "document", id: choice.documentId }
        : null;
  const label =
    choice && "title" in choice && choice.title ? choice.title : null;
  const out = await replaceSlot({
    anchor,
    slot: "detail",
    surface,
    workspaceId,
    userId,
    label,
    attribution,
    alsoInTx: input.alsoInTx,
  });
  return { surface, removed: out.removed };
}

/**
 * The Home a scope holds: the surface attached in its `detail` slot, as the
 * `home` row of `surfaces.forObject` reads it (a link document is an `app` row
 * with its `url` / `appId`), or null when it has none. The reader's floor
 * applies to the surface, as everywhere; a failed read THROWS (never "none").
 */
export async function readScopeHome(
  access: AccessContext,
  anchor: ScopeHomeAnchor
): Promise<SurfaceRow | null> {
  const rows = await readAttachedSurfaces(access, anchor);
  const home = rows.find((r) => r.slot === "detail");
  return home ? { ...home, relation: "home" } : null;
}
