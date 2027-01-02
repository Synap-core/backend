/**
 * Hub Protocol REST — whiteboards
 *
 * Agent-facing spatial composition surface: READ a board's content
 * (`GET /whiteboards/:viewId/scene`, `readBoardScene`) and PLACE on it
 * (`POST /whiteboards/:viewId/placements`, or `POST /whiteboards/placements`
 * with a `place`: `placeOnBoard`). Both are the same functions as MCP
 * `synap_read_board` / `synap_place_on_board`. Resources keep their own source
 * of truth; the board holds shapes that point at them.
 *
 * The board of a PLACE (`POST /boards/resolve`, `resolveBoardOfPlace`): the
 * one resolver the tRPC `views.resolveScopedSurface` also calls.
 */

import { db, views, eq, and } from "@synap/database";
import { viewReadableWhere } from "../../../utils/view-visibility.js";
import { grantReadPredicate } from "../../../access/grant-read.js";
import {
  hasScope,
  logger,
  resolveActorId,
  type HubHono,
  type HubVariables,
  httpStatusForTrpcError,
  requireUuidParam,
} from "./_shared.js";
import {
  BOARD_LAYOUT_CODES,
  BOARD_NAMED_TWICE_MESSAGE,
  BOARD_PLACE_FAILURES,
  BOARD_PLACE_MAX_BODY_BYTES,
  BoardPlaceSchema,
  BoardResolveRequestSchema,
  PlaceOnBoardRequestSchema,
  type BoardPlace,
  type PlaceOnBoardRequest,
} from "@synap-core/types/whiteboard";
import {
  ScopedBoardError,
  boardPlaceOfView,
  boardResolveReply,
  resolveScopedSurface,
} from "../../../services/whiteboards/scoped-board.js";
import {
  BoardPlaceError,
  placeOnBoard,
} from "../../../services/whiteboards/place-on-board.js";
import { bodyLimit } from "hono/body-limit";
import type { Context } from "hono";
import { z as zOpenapi } from "@hono/zod-openapi";
import { registerOpenApi } from "./_codecs/_register.js";
import { uuidParam, uuidQueryParam } from "./_codecs/_openapi.js";
import {
  BOARD_SCENE_FAILURES,
  BoardSceneReadError,
  readBoardScene,
} from "../../../services/whiteboards/read-board-scene.js";

// ── GET /whiteboards/:viewId/scene: the documented wire ─────────────────────

const PlacedBySchema = zOpenapi.object({
  agentUserId: zOpenapi.string().optional(),
  proposalId: zOpenapi.string().optional(),
});
const ArrowEndSchema = zOpenapi.object({
  shapeId: zOpenapi.string().nullable(),
  x: zOpenapi.number().nullable(),
  y: zOpenapi.number().nullable(),
  via: zOpenapi.enum(["binding", "legacy-terminal", "point"]),
});
const StyleSchema = zOpenapi.object({
  color: zOpenapi.string().optional(),
  fill: zOpenapi.string().optional(),
  size: zOpenapi.string().optional(),
  dash: zOpenapi.string().optional(),
});
/** `BoardLayoutReport` (@synap-core/types/whiteboard), documented. */
const BoardLayoutDoc = zOpenapi
  .object({
    status: zOpenapi.enum(["ok", "faults", "nothing_to_check", "unavailable"]),
    reason: zOpenapi.string().optional(),
    say: zOpenapi.string().optional(),
    covers: zOpenapi
      .object({
        scope: zOpenapi.enum(["board", "section", "placed"]),
        pieces: zOpenapi.number(),
        judged: zOpenapi.number(),
        notMeasured: zOpenapi.number(),
      })
      .optional(),
    faults: zOpenapi
      .array(
        zOpenapi.object({
          code: zOpenapi.enum(BOARD_LAYOUT_CODES),
          shapes: zOpenapi.array(zOpenapi.string()),
          count: zOpenapi.number(),
          wrong: zOpenapi.string(),
          fix: zOpenapi.string(),
        })
      )
      .optional(),
    more: zOpenapi.number().optional(),
    elsewhere: zOpenapi.number().optional(),
  })
  .openapi("BoardLayout", {
    description:
      "The layout faults of what agents placed, worst first, each with its fix. `unavailable` means the check did not run, never that the layout is good.",
  });
const BoardSceneReadSchema = zOpenapi
  .object({
    viewId: zOpenapi.string(),
    documentId: zOpenapi.string(),
    workspaceId: zOpenapi.string().nullable(),
    title: zOpenapi.string().nullable(),
    source: zOpenapi.enum(["live", "stored", "new"]),
    asOf: zOpenapi.string(),
    access: zOpenapi.enum(["read", "edit"]),
    contentVersion: zOpenapi.string().openapi({
      description:
        "The version of everything the board holds as read: a whole-board write (`synap_update_view_content`, `baseContentVersion`) is refused when the board has changed since.",
    }),
    legacyFormat: zOpenapi.literal(true).optional(),
    scene: zOpenapi.object({
      pages: zOpenapi.array(
        zOpenapi.object({
          id: zOpenapi.string(),
          name: zOpenapi.string().nullable(),
        })
      ),
      shapes: zOpenapi.array(
        zOpenapi.object({
          id: zOpenapi.string(),
          type: zOpenapi.string(),
          parentId: zOpenapi.string().nullable(),
          pageId: zOpenapi.string().nullable(),
          frameId: zOpenapi.string().nullable(),
          x: zOpenapi.number(),
          y: zOpenapi.number(),
          w: zOpenapi.number().nullable(),
          h: zOpenapi.number().nullable(),
          rotation: zOpenapi.number(),
          title: zOpenapi.string().optional(),
          text: zOpenapi.string().optional(),
          textTruncated: zOpenapi.literal(true).optional(),
          refs: zOpenapi
            .object({
              entityId: zOpenapi.string().optional(),
              entityType: zOpenapi.string().optional(),
              viewId: zOpenapi.string().optional(),
              viewType: zOpenapi.string().optional(),
              cellInstanceId: zOpenapi.string().optional(),
              cellKey: zOpenapi.string().optional(),
              url: zOpenapi.string().optional(),
              documentId: zOpenapi.string().optional(),
            })
            .optional(),
          style: StyleSchema.optional(),
          image: zOpenapi
            .object({
              assetId: zOpenapi.string().optional(),
              name: zOpenapi.string().optional(),
              mimeType: zOpenapi.string().optional(),
            })
            .optional(),
          artboard: zOpenapi
            .object({
              presetId: zOpenapi.string().optional(),
              pageIndex: zOpenapi.number().optional(),
              outputWidth: zOpenapi.number().optional(),
              outputHeight: zOpenapi.number().optional(),
            })
            .optional(),
          placedBy: PlacedBySchema.optional(),
          pending: zOpenapi.literal(true).optional(),
        })
      ),
      arrows: zOpenapi.array(
        zOpenapi.object({
          id: zOpenapi.string(),
          parentId: zOpenapi.string().nullable(),
          pageId: zOpenapi.string().nullable(),
          frameId: zOpenapi.string().nullable(),
          start: ArrowEndSchema,
          end: ArrowEndSchema,
          text: zOpenapi.string().optional(),
          bend: zOpenapi.number().optional(),
          style: StyleSchema.optional(),
          relationId: zOpenapi.string().optional(),
          graphSourced: zOpenapi.literal(true).optional(),
          placedBy: PlacedBySchema.optional(),
          pending: zOpenapi.literal(true).optional(),
        })
      ),
      counts: zOpenapi.object({
        records: zOpenapi.number(),
        shapes: zOpenapi.number(),
        arrows: zOpenapi.number(),
        byType: zOpenapi.record(zOpenapi.string(), zOpenapi.number()),
        skipped: zOpenapi.record(zOpenapi.string(), zOpenapi.number()),
      }),
      bounds: zOpenapi
        .object({
          x: zOpenapi.number(),
          y: zOpenapi.number(),
          w: zOpenapi.number(),
          h: zOpenapi.number(),
        })
        .nullable(),
      window: zOpenapi
        .object({
          frameId: zOpenapi.string().nullable(),
          offset: zOpenapi.number(),
          matched: zOpenapi.number(),
          nextOffset: zOpenapi.number().nullable(),
        })
        .optional(),
    }),
    layout: BoardLayoutDoc,
  })
  .openapi("BoardScene");
const BoardSceneQuerySchema = zOpenapi.object({
  frameId: zOpenapi.string().min(1).optional().openapi({
    description:
      "Only what this frame or artboard holds, at any depth (a shape id from the scene).",
  }),
  offset: zOpenapi.coerce.number().int().min(0).optional(),
  limit: zOpenapi.coerce.number().int().min(1).max(500).optional(),
});
const BoardSceneErrorSchema = zOpenapi.object({
  error: zOpenapi.string(),
  reason: zOpenapi
    .enum(
      Object.keys(BOARD_SCENE_FAILURES) as [
        keyof typeof BOARD_SCENE_FAILURES,
        ...Array<keyof typeof BOARD_SCENE_FAILURES>,
      ]
    )
    .optional(),
});

// ── POST /whiteboards/:viewId/placements: the documented wire ──────────────
// Parsed by `PlaceOnBoardRequestSchema` (@synap-core/types/whiteboard, the one
// contract); these schemas only document it.

/** Exported for the parity tripwire (same kinds as `BoardResourceRefSchema`). */
export const PlacementResourceDoc = zOpenapi
  .object({
    kind: zOpenapi.enum([
      "entity",
      "view",
      "cellInstance",
      "cellDefinition",
      "html",
      "artboard-deck",
      "automation",
      "url",
      "image",
      "document",
      "board",
      "note",
      "text",
      "section",
      "arrow",
    ]),
  })
  .passthrough()
  .openapi({
    description:
      "One thing to place (`BoardResourceRef`): entity {entityId, title?}, view {viewId}, cellInstance {cellInstanceId}, cellDefinition {cellKey, props?}, html {name, html}, artboard-deck {preset, title?, slides:[{html, title?}]}, automation {automationId, mode}, url {url, title?}, image {fileId | svg, title?} (a stored file: its file card; an svg: tldraw's image shape, copied onto the board), document {documentId} (a document card), board {viewId, title?} (another board's card), note {text, color?} (a sticky), text {text, color?, size?}, section {title, ref?, columns?}, arrow {from, to, label?} (shape ids or ref:<key>). Every piece also takes ref (its name in this call), parent (the section it goes in: ref:<key>, or a section's shape id) and main (one piece a call: larger, first). The door computes every size and position; the order given is kept.",
  });
/** Exported for the parity tripwire (same keys as `PlaceOnBoardRequestObject`). */
export const PlacementRequestDoc = zOpenapi
  .object({
    resources: zOpenapi.array(PlacementResourceDoc).max(50).optional(),
    options: zOpenapi
      .object({
        x: zOpenapi.number().optional(),
        y: zOpenapi.number().optional(),
        w: zOpenapi.number().optional(),
        h: zOpenapi.number().optional(),
        frameId: zOpenapi.string().optional(),
        frame: zOpenapi
          .object({
            key: zOpenapi.string(),
            title: zOpenapi.string().optional(),
          })
          .optional()
          .openapi({
            description:
              "A conversation's frame `shape:conv-<key>`: made when the board has none, reused (and its lastActiveAt moved) when it exists; the shapes go inside it. `frameId` wins when both are given.",
          }),
        layout: zOpenapi.enum(["stack", "grid", "flow", "freeform"]).optional(),
      })
      .optional(),
    update: zOpenapi
      .array(
        zOpenapi.object({
          shapeId: zOpenapi.string(),
          x: zOpenapi.number().optional(),
          y: zOpenapi.number().optional(),
          w: zOpenapi.number().optional(),
          h: zOpenapi.number().optional(),
          props: zOpenapi
            .record(zOpenapi.string(), zOpenapi.unknown())
            .optional(),
        })
      )
      .max(50)
      .optional(),
    arrange: zOpenapi
      .array(
        zOpenapi.object({
          section: zOpenapi.string(),
          pieces: zOpenapi.array(zOpenapi.string()).max(50).optional(),
          columns: zOpenapi.number().int().min(1).max(12).optional(),
        })
      )
      .max(50)
      .optional()
      .openapi({
        description:
          "Put pieces already on the board in a section (`section`: a section's shape id, or ref:<key> of one this call makes), in order; the section and all it holds are laid out again. With no `pieces`, just that. Governed as `update`.",
      }),
    remove: zOpenapi.array(zOpenapi.string()).max(50).optional(),
    idempotencyKey: zOpenapi.string().optional(),
    workspaceId: uuidQueryParam.optional(),
    reasoning: zOpenapi.string().optional(),
    sourceMessageId: zOpenapi.string().optional(),
  })
  .openapi("BoardPlacementRequest");
const BoardPlaceDoc = zOpenapi
  .object({
    kind: zOpenapi.enum(["pod", "space", "project", "junction"]),
    workspaceId: uuidQueryParam.optional(),
    projectId: uuidQueryParam.optional(),
  })
  .openapi("BoardPlace", {
    description:
      "A place (`BoardPlace`, @synap-core/types/whiteboard): {kind:'pod'} (your own board, one per person), {kind:'space', workspaceId}, {kind:'project', projectId}, {kind:'junction', workspaceId, projectId} (a space within a project). Space, project and junction boards are shared with their members.",
  });
const PlacementByPlaceRequestDoc = PlacementRequestDoc.extend({
  place: BoardPlaceDoc,
}).openapi("BoardPlacementByPlaceRequest");
const BoardResolveRequestDoc = zOpenapi
  .object({
    place: BoardPlaceDoc,
    create: zOpenapi.boolean().optional().openapi({
      description:
        "Default true: make the board when the place has none. false: only look, write nothing (`viewId` null when there is none).",
    }),
  })
  .openapi("BoardResolveRequest");
const BoardResolveReplyDoc = zOpenapi
  .object({
    viewId: zOpenapi.string().nullable(),
    documentId: zOpenapi.string().nullable(),
    title: zOpenapi.string().nullable(),
    created: zOpenapi.boolean(),
    place: BoardPlaceDoc,
  })
  .openapi("BoardResolveReply");
const BoardResolveErrorDoc = zOpenapi.object({
  error: zOpenapi.string(),
  reason: zOpenapi
    .enum(["forbidden", "not_found", "conflict", "bad_request"])
    .optional(),
});
const PlacementPartDoc = zOpenapi.object({
  status: zOpenapi.enum(["applied", "proposed"]),
  shapeIds: zOpenapi.array(zOpenapi.string()),
  target: zOpenapi.enum(["live", "stored"]).optional(),
  pending: zOpenapi.boolean().optional(),
  proposalId: zOpenapi.string().optional(),
  reviewUrl: zOpenapi.string().optional(),
});
const PlacementResultDoc = zOpenapi
  .object({
    viewId: zOpenapi.string(),
    documentId: zOpenapi.string(),
    workspaceId: zOpenapi.string().nullable(),
    created: PlacementPartDoc.optional(),
    updated: PlacementPartDoc.optional(),
    removed: PlacementPartDoc.optional(),
    layout: BoardLayoutDoc,
    warnings: zOpenapi.array(zOpenapi.string()).optional(),
    boxes: zOpenapi
      .record(
        zOpenapi.string(),
        zOpenapi.object({
          x: zOpenapi.number(),
          y: zOpenapi.number(),
          w: zOpenapi.number(),
          h: zOpenapi.number(),
        })
      )
      .optional()
      .openapi({
        description:
          "Where each written piece is on the page, by shape id (arrows have none).",
      }),
  })
  .openapi("BoardPlacementResult");
const PlacementErrorDoc = zOpenapi.object({
  error: zOpenapi.string(),
  reason: zOpenapi
    .enum(
      Object.keys(BOARD_PLACE_FAILURES) as [
        keyof typeof BOARD_PLACE_FAILURES,
        ...Array<keyof typeof BOARD_PLACE_FAILURES>,
      ]
    )
    .optional(),
});

export function registerWhiteboardsRoutes(app: HubHono) {
  registerOpenApi(app, {
    method: "get",
    path: "/whiteboards/{viewId}/scene",
    tags: ["Views"],
    summary: "What a whiteboard holds: its shapes, arrows and frames",
    description:
      "The board's content as a scene (`readBoardScene`, the same function as MCP `synap_read_board`): per shape its tldraw type, page-space bounds, parent and frame, what it references (entityId, viewId, cellInstanceId, url) and its text; arrows with the shape each end is bound to and `relationId`; artboard preset and page; `placedBy` / `pending` marks; counts and a bounding box. Read from the open room's live document when the board is open (`source: live`), else from the saved file (`stored`, which lags an open room by up to ~10 s), or empty when never saved (`new`). Readable by whoever may join the board's room. `frameId` narrows to one frame or artboard and `offset`/`limit` page the shapes (`scene.window.nextOffset`); `counts` and `bounds` always describe the whole board. A failed read is an error with a `reason`, never an empty board.",
    request: {
      params: zOpenapi.object({ viewId: uuidParam }),
      query: BoardSceneQuerySchema,
    },
    responses: {
      200: { description: "Board scene", schema: BoardSceneReadSchema },
      400: {
        description: "Not a whiteboard / bad id",
        schema: BoardSceneErrorSchema,
      },
      403: {
        description: "Missing scope or key confined elsewhere",
        schema: BoardSceneErrorSchema,
      },
      404: {
        description: "No such board, or not visible to you",
        schema: BoardSceneErrorSchema,
      },
      409: {
        description: "The board has no content document",
        schema: BoardSceneErrorSchema,
      },
      500: { description: "Internal error", schema: BoardSceneErrorSchema },
      502: {
        description: "The board's content could not be decoded",
        schema: BoardSceneErrorSchema,
      },
      503: {
        description: "The realtime server or storage did not answer",
        schema: BoardSceneErrorSchema,
      },
    },
  });

  /**
   * GET /whiteboards/:viewId/scene
   *
   * The governed READ door of a board's content (`readBoardScene`). Static
   * siblings of `/whiteboards/:viewId/*` only; no `/:id` catch-all precedes it.
   */
  app.get("/whiteboards/:viewId/scene", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const viewId = requireUuidParam(c, "viewId");
    if (viewId instanceof Response) return viewId;
    const query = BoardSceneQuerySchema.safeParse(c.req.query());
    if (!query.success) {
      return c.json(
        { error: query.error.issues.map((i) => i.message).join(", ") },
        400
      );
    }
    const userId = c.get("userId") as string;
    try {
      const read = await readBoardScene({
        viewId,
        userId,
        confinedWorkspaceId:
          (c.get("keyWorkspaceId") as string | null | undefined) ?? null,
        window: query.data,
      });
      return c.json(read);
    } catch (err) {
      if (err instanceof BoardSceneReadError) {
        return c.json({ error: err.message, reason: err.reason }, err.status);
      }
      logger.error({ err, viewId }, "whiteboard scene read failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  registerOpenApi(app, {
    method: "post",
    path: "/whiteboards/{viewId}/placements",
    tags: ["Views"],
    summary: "Place things on a whiteboard, or change what it holds",
    description:
      "The ONE governed place door (`placeOnBoard`, the same function as MCP `synap_place_on_board`). `resources` CREATES shapes: entity cards, views (a list, grid, gallery, kanban or pipeline draws in pod admin; any other type shows a door that opens it), cells, html (an html-embed cell), urls (an iframe-embed cell), automations, and artboard decks (one artboard per slide). By default they appear at once; an agent's are marked `meta.pending` (with `meta.placedBy` / `meta.placedAt`) until the person keeps or rejects them on the board. `update` (position, size, props) and `remove` change shapes already there and are proposals by default. Written into the open board (every viewer sees it) or, when nobody has it open, into its saved file. Shape ids are fixed by `idempotencyKey` (else by the request), so a retry replaces what the first call placed. Needs edit access to the board; a board of another space than `workspaceId` is not found. A body that also names a `place` is refused (400): a request names its board once (use `POST /whiteboards/placements` to name it by place). A refusal is an error with a `reason`; a refused call wrote nothing to the board, and everything granted lands in one write.",
    request: {
      params: zOpenapi.object({ viewId: uuidParam }),
      body: PlacementRequestDoc,
    },
    responses: {
      200: {
        description: "What was placed, changed or proposed",
        schema: PlacementResultDoc,
      },
      400: {
        description: "Bad request, unknown frame, shape or reference",
        schema: PlacementErrorDoc,
      },
      413: {
        description: "The request body is too large",
        schema: PlacementErrorDoc,
      },
      403: {
        description: "Missing scope, read-only, or denied",
        schema: PlacementErrorDoc,
      },
      404: {
        description: "No such board, or not in your space",
        schema: PlacementErrorDoc,
      },
      409: {
        description: "The board failed to load or has no document",
        schema: PlacementErrorDoc,
      },
      500: { description: "Internal error", schema: PlacementErrorDoc },
      502: {
        description: "The board or a cell could not be read or made",
        schema: PlacementErrorDoc,
      },
      503: {
        description:
          "The realtime server or storage did not answer, or the save did not land",
        schema: PlacementErrorDoc,
      },
      504: {
        description:
          "The write took too long and may have landed: retry is safe",
        schema: PlacementErrorDoc,
      },
    },
  });

  /**
   * POST /whiteboards/:viewId/placements
   *
   * THE place door (`placeOnBoard`): create shapes (governed `whiteboard/place`,
   * applied by default, pending-marked for an agent), change or remove shapes
   * (`whiteboard/update_shapes` / `whiteboard/delete_shapes`, proposals by
   * default). The board's own room floor, never the body's workspace.
   */
  app.post(
    "/whiteboards/:viewId/placements",
    bodyLimit({
      maxSize: BOARD_PLACE_MAX_BODY_BYTES,
      onError: (c) =>
        c.json(
          {
            error: `The request is larger than ${BOARD_PLACE_MAX_BODY_BYTES} bytes. Split it into several calls.`,
            reason: "bad_request",
          },
          413
        ),
    }),
    async (c) => {
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
        return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
      }
      const viewId = requireUuidParam(c, "viewId");
      if (viewId instanceof Response) return viewId;
      const raw = (await c.req.json().catch(() => null)) as unknown;
      if (raw === null)
        return c.json({ error: "Invalid JSON in request body" }, 400);
      // The URL names the board: a body `place` too is refused, never
      // silently dropped (no "which wins").
      if (namesKey(raw, "place")) return namedTwice(c);
      const request = parsePlaceRequest(c, raw);
      if (request instanceof Response) return request;
      const actor = await placeActor(c);
      if (actor instanceof Response) return actor;
      try {
        return c.json(await placeOnBoard({ viewId, ...actor, request }));
      } catch (err) {
        return placeErrorResponse(c, err, { viewId });
      }
    }
  );

  registerOpenApi(app, {
    method: "post",
    path: "/whiteboards/placements",
    tags: ["Views"],
    summary:
      "Place things on the board of a place, made by the first placement",
    description:
      "The same governed place door as `POST /whiteboards/{viewId}/placements` (`placeOnBoard`, MCP `synap_place_on_board` with `place`), naming the board by its PLACE instead of its id: your pod, a space, a project, or a space within a project. A body that also names a `viewId` is refused (400): a request names its board once. When the place has no board yet, the first call that creates shapes makes it (an empty board is infrastructure; what goes on it is governed as usual: an agent's shapes stay pending until the person keeps them). A call that only updates or removes never makes one. Reading the place follows its own access: the space must be readable, the project visible, and a key reaches only the places its binding and grant name. The result's `viewId` is the board.",
    request: { body: PlacementByPlaceRequestDoc },
    responses: {
      200: {
        description: "What was placed, changed or proposed",
        schema: PlacementResultDoc,
      },
      400: { description: "Bad request", schema: PlacementErrorDoc },
      403: {
        description:
          "Missing scope, read-only, denied, or the place is out of reach",
        schema: PlacementErrorDoc,
      },
      404: {
        description: "No such place, or it has no board to change",
        schema: PlacementErrorDoc,
      },
      413: {
        description: "The request body is too large",
        schema: PlacementErrorDoc,
      },
      500: { description: "Internal error", schema: PlacementErrorDoc },
      503: {
        description: "The realtime server or storage did not answer",
        schema: PlacementErrorDoc,
      },
      504: {
        description:
          "The write took too long and may have landed: retry is safe",
        schema: PlacementErrorDoc,
      },
    },
  });

  /**
   * POST /whiteboards/placements
   *
   * The place door by PLACE: `place` resolves the board (made by the first
   * placement), the rest of the body is the place door's request. Static:
   * registered beside `/whiteboards/:viewId/*`, one segment shorter.
   */
  app.post(
    "/whiteboards/placements",
    bodyLimit({
      maxSize: BOARD_PLACE_MAX_BODY_BYTES,
      onError: (c) =>
        c.json(
          {
            error: `The request is larger than ${BOARD_PLACE_MAX_BODY_BYTES} bytes. Split it into several calls.`,
            reason: "bad_request",
          },
          413
        ),
    }),
    async (c) => {
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
        return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
      }
      const raw = (await c.req.json().catch(() => null)) as unknown;
      if (raw === null || typeof raw !== "object" || Array.isArray(raw))
        return c.json({ error: "Invalid JSON in request body" }, 400);
      const { place: rawPlace, ...rest } = raw as Record<string, unknown>;
      // `place` names the board: a body `viewId` too is refused, never
      // silently dropped (no "which wins").
      if (namesKey(rest, "viewId")) return namedTwice(c);
      const place = BoardPlaceSchema.safeParse(rawPlace);
      if (!place.success) {
        return c.json(
          {
            error: `place: ${place.error.issues
              .map((i) => `${i.path.join(".") || "place"}: ${i.message}`)
              .join(", ")}`,
            reason: "bad_request",
          },
          400
        );
      }
      const request = parsePlaceRequest(c, rest);
      if (request instanceof Response) return request;
      const actor = await placeActor(c);
      if (actor instanceof Response) return actor;
      try {
        return c.json(
          await placeOnBoard({ place: place.data, ...actor, request })
        );
      } catch (err) {
        return placeErrorResponse(c, err, { place: place.data });
      }
    }
  );

  registerOpenApi(app, {
    method: "post",
    path: "/boards/resolve",
    tags: ["Views"],
    summary: "The board of a place: find it, or make it",
    description:
      "The ONE resolver of a place's board (`resolveBoardOfPlace`; tRPC `views.resolveScopedSurface` calls the same function). Places: your pod (your own board, one per person), a space, a project, or a space within a project (each shared with its members). `create` defaults to true: the board is made when the place has none (`created: true`) and you may write the place (the space's writers; the project's writing members, owner or the writers of its space); a reader of a place with no board gets `viewId: null`. With `create: false` it only looks and writes nothing: `viewId` is null when the place has no board yet. The space must be readable and the project visible; a key bound to a space reaches only that space's places, and a key must hold `view.read` at the place: one reading views only in named spaces reaches no place outside them, a pod-wide `view.read` reaches the pod's and a project's board. A place's board is separate from its Home.",
    request: { body: BoardResolveRequestDoc },
    responses: {
      200: { description: "The board, or null", schema: BoardResolveReplyDoc },
      400: { description: "Bad request", schema: BoardResolveErrorDoc },
      403: {
        description: "Missing scope, or the place is out of your reach",
        schema: BoardResolveErrorDoc,
      },
      404: {
        description: "No such project, or not visible to you",
        schema: BoardResolveErrorDoc,
      },
      409: {
        description: "The board exists but is not visible to you",
        schema: BoardResolveErrorDoc,
      },
      500: { description: "Internal error", schema: BoardResolveErrorDoc },
    },
  });

  /**
   * POST /boards/resolve
   *
   * Find (and by default make) the board of a place. A lazy look
   * (`create: false`) needs only the read scope; making one needs write.
   */
  app.post("/boards/resolve", async (c) => {
    const raw = (await c.req.json().catch(() => null)) as unknown;
    if (raw === null)
      return c.json(
        { error: "Invalid JSON in request body", reason: "bad_request" },
        400
      );
    const parsed = BoardResolveRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        {
          error: parsed.error.issues
            .map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
            .join(", "),
          reason: "bad_request",
        },
        400
      );
    }
    const create = parsed.data.create ?? true;
    const scope = create ? "hub-protocol.write" : "hub-protocol.read";
    if (!hasScope(c.get("scopes") as string[], scope)) {
      return c.json({ error: `Missing scope: ${scope}` }, 403);
    }
    const userId = c.get("userId") as string;
    const place = parsed.data.place;
    try {
      // The one resolver (`resolveBoardOfPlace` answers the same way); the
      // key's grant bounds the make (`view.create` in the place).
      const found = await resolveScopedSurface({
        userId,
        type: "whiteboard",
        place,
        create,
        confinedWorkspaceId:
          (c.get("keyWorkspaceId") as string | null | undefined) ?? null,
      });
      return c.json(boardResolveReply(found, place));
    } catch (err) {
      if (err instanceof ScopedBoardError) {
        return c.json({ error: err.message, reason: err.reason }, err.status);
      }
      logger.error({ err }, "board resolve failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * GET /whiteboards/:viewId/state
   *
   * Returns the board's metadata only (view row), with `place`: the place it
   * is the board of (`boardPlaceOfView`), null for any other view. Its CONTENT (shapes, arrows,
   * frames, from the live room or the stored file) is read through
   * `GET /whiteboards/:viewId/scene` (`readBoardScene`).
   */
  app.get("/whiteboards/:viewId/state", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }

    const viewId = requireUuidParam(c, "viewId");
    if (viewId instanceof Response) return viewId;
    // The list door's floor (`GET /views`): the caller's visibility (with a
    // project's board shared to its members) AND the key's grant. Without it, a
    // valid hub-protocol.read key could fetch ANY view's row by id, leaking its
    // documentId (the Yjs doc handle) across tenants on an id guess. A key
    // bound to one space reads only that space's boards (as `/scene`).
    const userId = c.get("userId") as string;
    const confined =
      (c.get("keyWorkspaceId") as string | null | undefined) ?? null;

    try {
      const view = await db.query.views.findFirst({
        where: and(
          eq(views.id, viewId),
          viewReadableWhere(userId, undefined),
          grantReadPredicate(views, userId)
        ),
      });

      if (!view || (confined && view.workspaceId !== confined)) {
        return c.json({ error: "Whiteboard not found" }, 404);
      }

      return c.json({
        viewId: view.id,
        documentId: view.documentId ?? null,
        title: view.name ?? null,
        workspaceId: view.workspaceId ?? null,
        place: boardPlaceOfView(view),
        note: "Live shape state is maintained in the Yjs document accessed by connected clients.",
      });
    } catch (err) {
      logger.error({ err, viewId }, "whiteboard state fetch failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });
}

type HubContext = Context<{ Variables: HubVariables }>;

/** Does a JSON body carry this key (any value but undefined)? */
function namesKey(raw: unknown, key: string): boolean {
  return (
    typeof raw === "object" &&
    raw !== null &&
    (raw as Record<string, unknown>)[key] !== undefined
  );
}

/** A request that names its board twice (a viewId AND a place). */
function namedTwice(c: HubContext): Response {
  return c.json(
    { error: BOARD_NAMED_TWICE_MESSAGE, reason: "bad_request" },
    400
  );
}

/** The place door's request, or the 400 that refuses it. */
function parsePlaceRequest(
  c: HubContext,
  raw: unknown
): PlaceOnBoardRequest | Response {
  const parsed = PlaceOnBoardRequestSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  return c.json(
    {
      error: parsed.error.issues
        .map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
        .join(", "),
      reason: "bad_request",
    },
    400
  );
}

/** Who places: from the verified key, never the body. */
async function placeActor(c: HubContext): Promise<
  | {
      userId: string;
      agentUserId: string | null;
      confinedWorkspaceId: string | null;
    }
  | Response
> {
  const userId = c.get("userId") as string;
  const agentUserId = c.get("agentUserId") as string | undefined;
  const actor = await resolveActorId(agentUserId, userId);
  if ("error" in actor) return c.json({ error: actor.error }, 400);
  return {
    userId,
    agentUserId: agentUserId ?? null,
    confinedWorkspaceId:
      (c.get("keyWorkspaceId") as string | null | undefined) ?? null,
  };
}

/** A place-door failure as its answer: a refusal keeps its reason. */
function placeErrorResponse(
  c: HubContext,
  err: unknown,
  board: { viewId: string } | { place: BoardPlace }
): Response {
  if (err instanceof BoardPlaceError) {
    return c.json({ error: err.message, reason: err.reason }, err.status);
  }
  logger.error({ err, board }, "whiteboard placement failed");
  return c.json(
    { error: err instanceof Error ? err.message : "Unknown error" },
    httpStatusForTrpcError(err)
  );
}
