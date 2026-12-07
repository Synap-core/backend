/**
 * A space's HOME, as the host that opens it needs it (design dddd1207,
 * founder decisions of 7 Dec 2026): what the space declares as its start
 * page, what to show when it declares nothing, and the projects that may
 * filter it.
 *
 *   startPage   the SAME row the find door reads (`surfacesForObject`, store
 *               `start-page`, `settings.layout.primarySurface`). Declared by
 *               the template, overridable per space (`setPrimarySurface`).
 *   fallback    only when no start page is declared: the main thing of the
 *               space, derived from its contract by the one derivation the
 *               agent's start block uses (`readSpaceStart` → `path.main`:
 *               `intent.primary`, else the first handled kind with a
 *               lifecycle). `none`: the space handles no kind with a
 *               lifecycle (a library); `unavailable`: the read failed (never
 *               folded into `none`).
 *   projects    the projects the caller sees that are homed in the space or
 *               use it: the very rule the project filter judges
 *               (`listProjectSpaceIds`: home, then `uses`). A store that could
 *               not be read is `projectsUnavailable`, never "no projects".
 *
 * A pure read: it changes nothing. The caller must read the space (the key's
 * binding and grant, then membership), the same check as the frame door.
 */
import { db, inArray, or, eq } from "@synap/database";
import { projects } from "@synap/database/schema";
import type { SurfaceRow } from "@synap-core/types/surfaces";
import { TRPCError } from "@trpc/server";
import { AccessContext, scopedDb } from "../../access/index.js";
import { listProjectsUsingWorkspace } from "../../utils/project-workspace.js";
import { readSpaceStart } from "../space-contract/space-start-read.js";
import { surfacesForObject } from "./for-object.js";
import { callerPrincipal, callerReadsLens } from "./frame-read.js";

/** How many projects the picker lists (a space with more is counted). */
export const SPACE_HOME_PROJECT_CAP = 50;

export type SpaceHomeFallback =
  | {
      status: "derived";
      /** The kind of the main thing, and its noun in the vocabulary's words. */
      kind: string;
      noun: string;
    }
  | { status: "none" }
  | { status: "unavailable"; error: string };

export interface SpaceHomeProject {
  id: string;
  name: string;
  /** Homed in the space, or used by it (a project homed here wins). */
  relation: "home" | "uses";
}

export interface SpaceHome {
  workspaceId: string;
  /** The declared start page, or null when the space declares none. */
  startPage: SurfaceRow | null;
  /** The start-page store could not be read: not "declares none". */
  startPageUnavailable: string | null;
  /** Present only when `startPage` is null and the store was read. */
  fallback: SpaceHomeFallback | null;
  projects: SpaceHomeProject[];
  /** Projects past the cap, not listed. */
  projectsOmitted: number;
  projectsUnavailable: string | null;
}

const message = (err: unknown): string =>
  (err instanceof Error ? err.message : String(err)).slice(0, 280);

export async function readSpaceHome(
  ctx: {
    userId: string;
    agentUserId?: string | null;
    keyWorkspaceId?: string | null;
    isHubProtocol?: boolean;
    access: AccessContext;
  },
  workspaceId: string
): Promise<SpaceHome> {
  const principal = callerPrincipal(ctx);
  if (!(await callerReadsLens(principal, workspaceId))) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "You cannot read this space.",
    });
  }

  const [pageRead, projectsRead] = await Promise.allSettled([
    surfacesForObject(
      { userId: ctx.userId, access: ctx.access },
      { kind: "workspace", id: workspaceId, workspaceId },
      ["start-page"]
    ),
    readHomeProjects(ctx, workspaceId),
  ]);

  let startPage: SurfaceRow | null = null;
  let startPageUnavailable: string | null = null;
  if (pageRead.status === "fulfilled") {
    startPage =
      pageRead.value.rows.find((r) => r.source === "start-page") ?? null;
    if (pageRead.value.unavailable.length > 0) {
      startPageUnavailable = pageRead.value.unavailable[0]!.error;
    }
  } else if (
    pageRead.reason instanceof TRPCError &&
    pageRead.reason.code === "NOT_FOUND"
  ) {
    throw pageRead.reason;
  } else {
    startPageUnavailable = message(pageRead.reason);
  }

  // The fallback is derived only for a space that declares no start page, and
  // only when that was actually read (an unread store is not "declares none").
  let fallback: SpaceHomeFallback | null = null;
  if (!startPage && startPageUnavailable === null) {
    fallback = await readFallback(ctx, workspaceId);
  }

  return {
    workspaceId,
    startPage,
    startPageUnavailable,
    fallback,
    ...(projectsRead.status === "fulfilled"
      ? {
          projects: projectsRead.value.items,
          projectsOmitted: projectsRead.value.omitted,
          projectsUnavailable: null,
        }
      : {
          projects: [],
          projectsOmitted: 0,
          projectsUnavailable: message(projectsRead.reason),
        }),
  };
}

/** The main thing of the space, by the start block's own derivation. */
async function readFallback(
  ctx: { userId: string; agentUserId?: string | null; isHubProtocol?: boolean },
  workspaceId: string
): Promise<SpaceHomeFallback> {
  try {
    const start = await readSpaceStart(
      {
        userId: ctx.userId,
        agentUserId: ctx.agentUserId ?? null,
        isHubProtocol: ctx.isHubProtocol,
      },
      workspaceId
    );
    const path = start.path;
    if (path.status === "derived") {
      return {
        status: "derived",
        kind: path.value.main,
        noun: path.value.mainNoun,
      };
    }
    if (path.status === "missing") return { status: "none" };
    return { status: "unavailable", error: path.error };
  } catch (err) {
    if (err instanceof Error && err.name === "SpaceContractNotFound") {
      throw new TRPCError({ code: "NOT_FOUND", message: err.message });
    }
    return { status: "unavailable", error: message(err) };
  }
}

/** The projects the caller sees that are homed in the space or use it. */
async function readHomeProjects(
  ctx: { userId: string; agentUserId?: string | null },
  workspaceId: string
): Promise<{ items: SpaceHomeProject[]; omitted: number }> {
  const usedIds = await listProjectsUsingWorkspace(db, workspaceId, ctx.userId);
  const rows = await scopedDb(
    AccessContext.agent({
      userId: ctx.userId,
      agentUserId: ctx.agentUserId ?? null,
    })
  ).findMany<{ id: string; name: string; workspaceId: string | null }>(
    projects,
    {
      where: or(
        eq(projects.workspaceId, workspaceId),
        usedIds.length > 0 ? inArray(projects.id, usedIds) : undefined
      ),
      columns: { id: true, name: true, workspaceId: true },
      // A space has a few projects: read a bounded page, order by name here.
      limit: 4 * SPACE_HOME_PROJECT_CAP,
    } as never
  );
  const sorted = [...rows].sort((a, b) => a.name.localeCompare(b.name));
  const items = sorted
    .slice(0, SPACE_HOME_PROJECT_CAP)
    .map((p): SpaceHomeProject => ({
      id: p.id,
      name: p.name,
      relation: p.workspaceId === workspaceId ? "home" : "uses",
    }));
  return {
    items,
    omitted: Math.max(0, sorted.length - SPACE_HOME_PROJECT_CAP),
  };
}
