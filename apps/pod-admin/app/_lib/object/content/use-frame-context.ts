"use client";

/**
 * What a frame is about, and the brand it draws in (frame contract v3,
 * `@synap-core/types/cell-bridge` `SurfaceContext`), read once per frame
 * from the pod's one door (`surfaces.context`, `resolveSurfaceContext`).
 * Both of pod admin's frames read it here: a stored HTML page (`html-frame`)
 * and a module cell (`module-frame`, the renderer bundle's cells).
 *
 * Four states, never folded: no anchor (nothing to ask: the frame runs as
 * before, and `context()` answers that there is none), loading (the frame
 * waits, so it is built once with its brand), ready, and failed (the frame
 * still runs, in the console's own tokens, and `context()` answers the
 * error: a failed read is never an empty context). A frame that draws a
 * space or a project (`contextRequired`) does not run on a failed read: its
 * host draws the failure with Retry (`retry`).
 */

import type { SurfaceContext } from "@synap-core/types/cell-bridge";
import { useMemo } from "react";
import { trpc } from "../../../../lib/trpc";

/**
 * The engine objects a frame draws on their own page (wave eb60e1fd): a
 * playbook, an automation, or a run (`playbook_run`, `automation_run`, a
 * `session`). The pod places each (`surfaces.context`), and the cell reads
 * WHAT it draws from the anchor alone.
 */
export const ENGINE_FRAME_ANCHOR_KINDS = [
  "playbook",
  "automation",
  "playbook_run",
  "automation_run",
  "session",
] as const;
export type EngineFrameAnchorKind = (typeof ENGINE_FRAME_ANCHOR_KINDS)[number];

/**
 * The object a frame is anchored to. A space or a project is the anchor of a
 * frame that draws it whole (the space map on its console page): its
 * context names every space it spans (`workspaceIds`, frame contract 7). An
 * engine object is the anchor of its page's cell.
 */
export interface FrameAnchor {
  kind:
    | "entity"
    | "document"
    | "view"
    | "workspace"
    | "project"
    // A goal, a session: the frame that draws its Home.
    | "track"
    | "session"
    | EngineFrameAnchorKind;
  id: string;
}

/** The anchors a frame draws WHOLE: it cannot be drawn without its context. */
export type ScopeFrameAnchor = FrameAnchor & { kind: "workspace" | "project" };

export type FrameContextState =
  | { state: "none" }
  | { state: "loading" }
  | { state: "ready"; context: SurfaceContext }
  | { state: "failed"; error: string; retry?: () => void };

/**
 * The anchor a module frame draws, from what it is: the scope the host names
 * (a space or a project), else an entity, else a view, else a document.
 */
export function moduleFrameAnchor(identity: {
  anchor?: FrameAnchor;
  entityId?: string;
  viewId?: string;
  documentId?: string;
}): FrameAnchor | null {
  if (identity.anchor) return identity.anchor;
  if (identity.entityId) return { kind: "entity", id: identity.entityId };
  if (identity.viewId) return { kind: "view", id: identity.viewId };
  if (identity.documentId) return { kind: "document", id: identity.documentId };
  return null;
}

/**
 * Whether a frame cannot run without its context: a frame that draws a space,
 * a project, a goal or an engine object learns WHAT it draws only from it. A failed
 * read is then a failed draw (with Retry), never a frame that runs on
 * nothing. Any other frame (an entity, a view, a document: each also named in
 * its init) still runs, and `context()` answers the error.
 */
export function contextRequired(anchor: FrameAnchor | null): boolean {
  if (!anchor) return false;
  return (
    anchor.kind === "workspace" ||
    anchor.kind === "project" ||
    anchor.kind === "track" ||
    (ENGINE_FRAME_ANCHOR_KINDS as readonly string[]).includes(anchor.kind)
  );
}

/**
 * The host's own filters on what the frame shows (the space map's
 * `?layer=`), laid over the pod's: the pod answers `filters: {}` for a space
 * or a project, so the host is the only one who knows them. They ride
 * `synap:init` and `context()` alike.
 */
export function withHostFilters(
  state: FrameContextState,
  filters: Record<string, unknown> | undefined
): FrameContextState {
  if (state.state !== "ready" || !filters || Object.keys(filters).length === 0)
    return state;
  return {
    state: "ready",
    context: {
      ...state.context,
      filters: { ...state.context.filters, ...filters },
    },
  };
}

/**
 * The lens a frame reads and writes in. A project anchor reads with the
 * project lens (`projectId`: the pod reads each space op in every space of
 * the project the caller reads), in the project's own space (a project
 * with no home space: the first space it spans, so a space op is not
 * refused for want of one); any other frame reads in the host's space.
 */
export function frameLensFor(
  anchor: FrameAnchor | null,
  workspaceId: string | null,
  state: FrameContextState,
  /**
   * The host's project FILTER (frame contract 18): this space, only what is
   * filed in this project. Only a frame in a space that is not itself on a
   * project carries it; the host stamps it, never the frame's params.
   */
  projectFilter?: string | null
): {
  workspaceId: string | null;
  projectId: string | null;
  projectFilter?: string;
} {
  if (anchor?.kind !== "project")
    return {
      workspaceId,
      projectId: null,
      ...(workspaceId && projectFilter ? { projectFilter } : {}),
    };
  const context = state.state === "ready" ? state.context : null;
  return {
    workspaceId:
      workspaceId ?? context?.workspaceId ?? context?.workspaceIds?.[0] ?? null,
    projectId: anchor.id,
  };
}

/** The brand CSS a frame writes after the console's tokens, when it has one. */
export function frameBrandCss(state: FrameContextState): string | null {
  return state.state === "ready" ? (state.context.brand?.css ?? null) : null;
}

/**
 * The host's answer to `synap:context`: the context, or the read's error.
 * Undefined when the frame has no anchor (the bridge says there is none).
 */
export function frameContextAnswer(
  state: FrameContextState
): (() => Promise<SurfaceContext>) | undefined {
  if (state.state === "ready") return async () => state.context;
  if (state.state === "failed") {
    const error = state.error;
    return async () => {
      throw new Error(error);
    };
  }
  return undefined;
}

export function useFrameContext(
  anchor: FrameAnchor | null | undefined,
  theme: "light" | "dark",
  locale?: string
): FrameContextState {
  const query = trpc.surfaces.context.useQuery(
    {
      kind: anchor?.kind ?? "entity",
      id: anchor?.id ?? "",
      theme,
      ...(locale ? { locale } : {}),
    },
    {
      enabled: !!anchor,
      // A brand changes rarely; a frame re-asks only on a new anchor or theme.
      staleTime: 5 * 60_000,
      retry: 1,
    }
  );
  const has = !!anchor;
  // raw-detail: the frame bridge's answer, and behind DrawFailed's Details
  const failed = query.isError
    ? query.error?.message || "The frame's context could not be read."
    : null;
  const data = query.data as SurfaceContext | undefined;
  const { refetch } = query;
  // One object per answer: a host keys its frame's bridge on it.
  return useMemo((): FrameContextState => {
    if (!has) return { state: "none" };
    if (failed !== null)
      return { state: "failed", error: failed, retry: () => void refetch() };
    if (!data) return { state: "loading" };
    return { state: "ready", context: data };
  }, [has, failed, data, refetch]);
}
