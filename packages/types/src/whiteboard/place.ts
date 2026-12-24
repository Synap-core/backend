/**
 * The board of a PLACE: the one whiteboard each place has, made on first use
 * (founder, 22 Dec 2026; plan "boards per place", step S1).
 *
 *   - `pod`: the person's own board. One PER PERSON: two members of one pod
 *     never share it.
 *   - `space`: the space's board, shared with the space's members.
 *   - `project`: the project's board (no space), shared with the project's
 *     members.
 *   - `junction`: a space within a project, shared with the space's members
 *     who can see the project.
 *
 * ONE place type: the Hub resolve door (`POST /api/hub/boards/resolve`), the
 * place door by place (`POST /api/hub/whiteboards/placements`, MCP
 * `synap_place_on_board` with `place`) and the SDK all import it from here.
 * A place's board is a `views` row of type `whiteboard` marked
 * `metadata.scopedSurface`; it is separate from the place's Home.
 *
 * Schemas are exported WHOLE so a caller parses with them and never composes
 * them into its own zod instance (this package and its consumers may resolve
 * different zod majors).
 */

import { z } from "zod";

export const BOARD_PLACE_KINDS = [
  "pod",
  "space",
  "project",
  "junction",
] as const;
export type BoardPlaceKind = (typeof BOARD_PLACE_KINDS)[number];

export const BoardPlaceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pod") }).strict(),
  z
    .object({ kind: z.literal("space"), workspaceId: z.string().uuid() })
    .strict(),
  z
    .object({ kind: z.literal("project"), projectId: z.string().uuid() })
    .strict(),
  z
    .object({
      kind: z.literal("junction"),
      workspaceId: z.string().uuid(),
      projectId: z.string().uuid(),
    })
    .strict(),
]);
export type BoardPlace = z.infer<typeof BoardPlaceSchema>;

/**
 * `POST /api/hub/boards/resolve`. `create` defaults to true (the board is made
 * when the place has none); `create: false` only looks and writes nothing.
 */
export const BoardResolveRequestSchema = z
  .object({
    place: BoardPlaceSchema,
    create: z.boolean().optional(),
  })
  .strict();
export type BoardResolveRequest = z.infer<typeof BoardResolveRequestSchema>;

/**
 * The reply: the board's view id, or null when the place has none and
 * `create` was false. `documentId` is the board's document, the id a board is
 * opened by (an app cannot look it up from the view), null when there is no
 * board. `created` is true only when this call made it. `title`
 * is the board's own name (`views.name`; a board made by the resolver is
 * named after its type, "whiteboard", until someone renames it), null when
 * there is no board.
 */
export interface BoardResolveReply {
  viewId: string | null;
  documentId: string | null;
  title: string | null;
  created: boolean;
  place: BoardPlace;
}

/**
 * A place-door request names its board ONCE: by view id (in the URL, or the
 * body's `viewId`) or by `place`, never both. The doors refuse both with
 * this reason (400 `bad_request`).
 */
export const BOARD_NAMED_TWICE_MESSAGE =
  "Name the board once: a viewId or a place, not both.";

/** The two scope columns a place sets on its board's row. */
export function boardPlaceScope(place: BoardPlace): {
  workspaceId: string | null;
  projectId: string | null;
} {
  switch (place.kind) {
    case "pod":
      return { workspaceId: null, projectId: null };
    case "space":
      return { workspaceId: place.workspaceId, projectId: null };
    case "project":
      return { workspaceId: null, projectId: place.projectId };
    case "junction":
      return { workspaceId: place.workspaceId, projectId: place.projectId };
  }
}

/** The place two scope columns name (the inverse of `boardPlaceScope`). */
export function boardPlaceOf(scope: {
  workspaceId?: string | null;
  projectId?: string | null;
}): BoardPlace {
  const { workspaceId, projectId } = scope;
  if (workspaceId && projectId)
    return { kind: "junction", workspaceId, projectId };
  if (workspaceId) return { kind: "space", workspaceId };
  if (projectId) return { kind: "project", projectId };
  return { kind: "pod" };
}
