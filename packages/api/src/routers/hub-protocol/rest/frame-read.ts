/**
 * Hub Protocol REST — THE frame read door.
 *
 * POST /frame/read  { surface: {kind:"cell", typeKey} | {kind:"document", id}
 *                              | {kind:"draft", draftId}
 *                              | {kind:"board", documentId}
 *                              | {kind:"room", channelId}
 *                              | {kind:"proposal", proposalId}
 *                              | {kind:"cell-version", cellId, version},
 *                     op, params?, workspaceId?, projectId?, projectFilter?,
 *                     documentId?, podWide?, withMyData?, loadId?, depth? }
 *
 * A host that reads the pod over Hub REST (the desktop, relay, a generated
 * app) forwards each `window.synap.query(op, params)` of a frame here. The
 * same function as tRPC `surfaces.frameRead` (`frameRead`,
 * `services/surfaces/frame-read.ts`), as the caller's own user:
 *
 *   200 the read's answer, exactly what the op's procedure returns
 *   400 an op outside `CELL_BRIDGE_READ_OPS` (`FRAME_READ_UNKNOWN_OP`), a
 *       malformed body, or a refusal of the read itself (a missing param)
 *   403 the surface does not declare this read (`FRAME_READ_UNDECLARED`;
 *       a cell or a proposed cell that declares no reads reads nothing),
 *       a proposal
 *       read without `withMyData: true` (`FRAME_READ_REVIEW_SAMPLE_ONLY`: a
 *       review frame runs on the host's sample data until the viewer chose
 *       "Run with my data"; the same for a cell version), `withMyData: true`
 *       on a proposal or a cell version from an agent key, the Intelligence
 *       Service's key or a key handed to another app
 *       (`FRAME_READ_PERSON_ONLY`: only a person opts in),
 *       the draft is another person's (`FRAME_DRAFT_NOT_YOURS`), the caller
 *       cannot read the space it names, or the page is in another space than
 *       the one the caller's key is bound to (`FRAME_SPACE_FORBIDDEN`)
 *   404 the cell type, html page, board, room (a channel the caller cannot
 *       read), pending cell proposal or cell
 *       version is not found for this caller (a version of a cell in a space
 *       the person cannot read, a draft included, is the same 404)
 *   5xx a failed read, never an empty answer
 *
 * A POST that READS (`GRANT_REST_POST_READS`, `access/grant-door-fence.ts`):
 * it writes no pod data, only its own log line (`frame_read_log`).
 */

import { z } from "@hono/zod-openapi";

import {
  FRAME_SURFACE_KINDS,
  frameRead,
  FrameReadError,
} from "../../../services/surfaces/frame-read.js";
import { getRequestGrant } from "@synap/database";
import { frameRoomOnlyRefusal } from "../../../services/surfaces/frame-room-grant.js";
import { isFencedBarSurface } from "../../../services/surfaces/frame-bar-grant.js";
import { createHubProtocolCallerContext } from "../utils.js";

import { ErrorSchema } from "./_codecs/_openapi.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  confineWorkspaceOrForbidden,
  hasScope,
  httpStatusForTrpcError,
  isNonCliIntegrationKey,
  logger,
  type HubHono,
} from "./_shared.js";

const FrameReadBodySchema = z.object({
  surface: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("cell"), typeKey: z.string().min(1).max(200) }),
    z.object({ kind: z.literal("document"), id: z.string().uuid() }),
    // A person's own unsaved draft (a preview): reads with their access.
    z.object({ kind: z.literal("draft"), draftId: z.string().uuid() }),
    // A pod app's board (`<SynapBoard>`): the whiteboard view on this
    // document, read as the caller, answering only the board's read set.
    z.object({ kind: z.literal("board"), documentId: z.string().uuid() }),
    // A pod app's room: ONE conversation, read as the caller, answering only
    // the room's read set (each channel read pinned to this channel).
    z.object({ kind: z.literal("room"), channelId: z.string().uuid() }),
    // A cell someone proposed, run in review: only the reads its pending
    // `cell/define` proposal declares, as the caller, who may see it.
    z.object({ kind: z.literal("proposal"), proposalId: z.string().uuid() }),
    // A kept version of a cell (a draft, the live one, a superseded one),
    // previewed: only the reads THAT version declares, in the cell's space.
    z.object({
      kind: z.literal("cell-version"),
      cellId: z.string().uuid(),
      version: z.number().int().positive(),
    }),
  ]),
  op: z.string().min(1).max(64),
  params: z.record(z.string(), z.unknown()).optional(),
  workspaceId: z.string().uuid().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
  // The host's project filter (frame contract 18), a cell with a workspaceId only.
  projectFilter: z.string().uuid().nullable().optional(),
  // The host's document (frame contract 68): the one it draws a cell or a
  // draft for, read by `comments.threads`; a page is its own, others ignore it.
  documentId: z.string().uuid().nullable().optional(),
  // The host's pod-wide lens (frame contract 39): the command bar's cell
  // only, on find.things or search.records only.
  podWide: z.boolean().optional(),
  // A review surface only (a proposal, a cell version): a PERSON chose
  // "Run with my data"; an agent or an app's key is refused.
  withMyData: z.boolean().optional(),
  // The frame load this read belongs to and its depth (`read-load.ts`):
  // logged when valid, dropped otherwise, never an error, never access.
  loadId: z.unknown().optional(),
  depth: z.unknown().optional(),
});

/** A refusal: the message, and the machine code of the door's refusals. */
const FrameReadErrorSchema = z.object({
  error: z.string(),
  code: z.string().optional(),
  // The permissions a key lacks, when permissions would open the read.
  missing: z.array(z.string()).optional(),
});

export function registerFrameReadRoutes(app: HubHono): void {
  registerOpenApi(app, {
    method: "post",
    path: "/frame/read",
    tags: ["Surfaces"],
    summary: "A framed surface's read, checked against what it declares",
    description:
      'The one frame read door. A host forwards each `window.synap.query(op, params)` of a frame here with the surface the frame draws (`{kind:"cell", typeKey}`, `{kind:"document", id}` for an html page, or `{kind:"draft", draftId}` for the caller\'s own unsaved draft, or `{kind:"board", documentId}` for a pod app\'s board: the whiteboard view on that document, which the caller must read, in its own space, answering only the board\'s read set `BOARD_FRAME_READS`, or `{kind:"room", channelId}` for a pod app\'s room of ONE conversation: the channel, which the caller must read (the person\'s channel rule, the key\'s binding and grant; else 404), in the channel\'s own space, answering only the room\'s read set `roomFrameReads(channelId)` (chat.channel, chat.messages, chat.members, chat.mentionables, chat.proposals and sessions.room pinned to THIS channel; sessions.ask, proposals.get and users.me on the caller\'s floor; any other op or channel: 403 `code: FRAME_READ_UNDECLARED`; a key pinned to spaces holds each op\'s permissions, `ROOM_SURFACE_GRANT` (channel.read, plus proposal.read or session.read for the ops that read those): a missing one is 403 `code: FRAME_ROOM_PERMISSION` with `missing`, never an empty list; `proposals.get` and `sessions.ask` also name an object tied to THIS room (a request filed from it; a session of it or asked in it), else 404), or `{kind:"proposal", proposalId}` for a cell someone proposed, run in review: a PENDING `cell/define` proposal the caller may see, answering only the reads its payload declares (none declared: every read refused), in the proposal\'s own space, and only when the body carries `withMyData: true` (the viewer chose "Run with my data"; without it every read is refused, 403 `code: FRAME_READ_REVIEW_SAMPLE_ONLY`, and the host answers from sample data), or `{kind:"cell-version", cellId, version}` for a kept version of a cell (a draft, the live one or a superseded one) previewed, under the same review rule: only the reads THAT version declares (none declared: every read refused), in the cell\'s own space (a pod-wide cell in the host\'s lens), visible to whoever may read the cell\'s space (any version the caller may not see, a draft included: 404), and real data only with `withMyData: true`. Only a person opts in: `withMyData: true` on a proposal or a cell version from an agent key, the Intelligence Service\'s key or a key handed to another app is refused (403 `code: FRAME_READ_PERSON_ONLY`)) and its lens (`workspaceId`, used for a cell or a draft; a page reads in its own space). ' +
      "A cell or a draft on a project also names `projectId`: a space read (entities.list, views.list, flow.of, automations.list, automations.runs, playbooks.list, surfaces.of, connections.list, capabilities.list, space.health) then runs in every space of the project the caller reads, never more, and answers `{projectId, spaces: [{workspaceId, status: ok, answer} | {workspaceId, status: unavailable, error}], omitted}`; a project the caller cannot see is 403 (`code: FRAME_SPACE_FORBIDDEN`). " +
      "A cell with a `workspaceId` may instead name `projectFilter` (frame contract 18, never together with `projectId`): the read stays in that one space and answers only what is filed in the project (entities.list, lifecycle.board of a kind). The project must be visible to the caller (else 403 `FRAME_SPACE_FORBIDDEN`, the same as a project that does not exist) and homed in or used by the space (else 403 `FRAME_PROJECT_NOT_IN_SPACE`); an op that is a set of the space's records and cannot be narrowed is 400 `FRAME_PROJECT_FILTER_UNSUPPORTED`, never the whole space (`CELL_BRIDGE_PROJECT_FILTER_OPS`). " +
      "A cell or a draft drawn for a document may name `documentId` (frame contract 68): `comments.threads` reads that document's comment threads, never one the frame's params name; a page (`{kind:\"document\", id}`) is its own document, every other surface ignores it, and a read of `comments.threads` with no document is 400. " +
      "The command bar's host may name `podWide: true` (frame contract 39) on `find.things`, `search.records`, `palette.search`, `palette.route` or `palette.acts`: the read runs on the caller's whole floor instead of the page's space. So may the host of an installed cell of Synap's own renderer pack that declares `save_page` or `save_slides` (frame contract 78), on `palette.search` alone. Any other surface, any other op, or `podWide` with a project lens or filter is refused (`code: FRAME_POD_LENS_REFUSED`); a key bound to one space reads no pod-wide floor (403 `FRAME_SPACE_FORBIDDEN`). " +
      "The op must be a frame read (`CELL_BRIDGE_READ_OPS`); a read the surface's declared `reads` do not name is refused (403, `code: FRAME_READ_UNDECLARED`); a cell that declares no reads reads nothing (403, `code: FRAME_READ_UNDECLARED`); a page that declares none is answered and logged as undeclared. A draft declares nothing: it is answered with the caller's access and logged as a draft (a preview); another person's draft is refused (403, `code: FRAME_DRAFT_NOT_YOURS`). The read runs as the caller, floored to what they may see. Every call is logged. Reads are budgeted per caller and surface: past the budget the door answers 429 (`code: FRAME_READ_RATE_LIMITED`). " +
      "A key that does not read the whole floor (a pod app's key, pinned to spaces, holding `channel.read`) is admitted here to read a ROOM, or the pod's command bar (`{kind:\"cell\", typeKey}` naming the default renderer pack's command bar cell, its pod-wide installed row): any other surface is 403 `code: FRAME_ROOM_ONLY` with `missing`. The command bar reads, for such a key, only in a space where it reads every subject of the frame floor whole (entity, document, view, session, proposal, channel, playbook, project, track, widget; every kind, no project or object pin): another space, `podWide`, or no lens is 403 `code: FRAME_SPACE_FORBIDDEN` (with `missing` for a space), and a project lens reads only the project's spaces it reads whole. " +
      `Surface kinds: ${FRAME_SURFACE_KINDS.join(", ")}.`,
    request: { body: FrameReadBodySchema },
    responses: {
      200: {
        description:
          "The read's answer: exactly what the op's procedure returns (an object, or a list for list reads).",
        schema: z.union([
          z.record(z.string(), z.unknown()),
          z.array(z.unknown()),
        ]),
      },
      400: { description: "Bad request", schema: FrameReadErrorSchema },
      403: { description: "Forbidden", schema: FrameReadErrorSchema },
      404: { description: "Not found", schema: FrameReadErrorSchema },
      429: {
        description:
          "Too many reads of this surface by this caller (`code: FRAME_READ_RATE_LIMITED`); try again shortly",
        schema: FrameReadErrorSchema,
      },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  app.post("/frame/read", async (c) => {
    const scopes = c.get("scopes") as string[];
    if (!hasScope(scopes, "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: "Body must be JSON" }, 400);
    }
    const parsed = FrameReadBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        {
          error: parsed.error.issues
            .map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
            .join("; "),
        },
        400
      );
    }
    // A key bound to one space reads in that space only.
    const confined = confineWorkspaceOrForbidden(c, parsed.data.workspaceId);
    if (!confined.ok) return c.json({ error: confined.error }, 403);
    const userId = c.get("userId") as string | undefined;
    if (!userId) return c.json({ error: "Unauthenticated" }, 403);
    // The key's own binding rides on the context: a page reads in ITS space,
    // so the door must refuse one outside the key's (not only the lens).
    const keyType = (c.get("keyType") as string | undefined) ?? null;
    const keyWorkspaceId =
      (c.get("keyWorkspaceId") as string | null | undefined) ?? null;
    // A key that does not read the whole frame floor (a pod app's key, pinned
    // to spaces) is admitted by the fence on `channel.read` and reads a ROOM
    // or the command bar only: every other surface is refused here, FIRST, before anything is
    // loaded or logged (`FRAME_READ`, `frame-room-grant.ts`). This is the one
    // door the fence widened; in-process callers of `frameRead` (the published
    // page) are not judged here.
    // Only a caller the fence admitted through the room arm is judged: every
    // other caller reads as it always did (`frameRoomAdmission`).
    // The second arm (plan "one input", lane E): the pod's command bar cell,
    // which `frameRead` then reads only in a space the key reads whole
    // (`frame-bar-grant.ts`). Decided here by the type key alone, before
    // anything is loaded or logged.
    let frameBarArm = false;
    if (c.get("frameRoomAdmitted") && parsed.data.surface.kind !== "room") {
      frameBarArm = await isFencedBarSurface(parsed.data.surface);
      const roomOnly = frameBarArm
        ? null
        : frameRoomOnlyRefusal(getRequestGrant());
      if (roomOnly) {
        return c.json(
          {
            error: roomOnly.message,
            code: "FRAME_ROOM_ONLY",
            missing: roomOnly.missing,
          },
          403
        );
      }
    }
    try {
      const ctx = await createHubProtocolCallerContext(
        userId,
        scopes,
        confined.workspaceId ?? null,
        null,
        null,
        (c.get("agentUserId") as string | undefined) ?? null,
        keyType,
        keyWorkspaceId
      );
      const answer = await frameRead(
        {
          ...ctx,
          keyType,
          keyWorkspaceId,
          // A key handed to another app opts no review into real data.
          keyHandedToApp: isNonCliIntegrationKey(
            keyType ?? undefined,
            c.get("keyHubId")
          ),
          // Admitted through the command bar arm: its lens is judged against
          // the key's grant, space by space (`frame-bar-grant.ts`).
          ...(frameBarArm ? { frameBarArm: true } : {}),
        },
        {
          surface: parsed.data.surface,
          op: parsed.data.op,
          params: parsed.data.params,
          workspaceId: confined.workspaceId ?? null,
          projectId: parsed.data.projectId ?? null,
          projectFilter: parsed.data.projectFilter ?? null,
          documentId: parsed.data.documentId ?? null,
          podWide: parsed.data.podWide,
          withMyData: parsed.data.withMyData,
          loadId: parsed.data.loadId,
          depth: parsed.data.depth,
        }
      );
      return c.json(answer as never);
    } catch (err) {
      if (err instanceof FrameReadError) {
        return c.json(
          {
            error: err.message,
            code: err.code,
            ...(err.missing ? { missing: err.missing } : {}),
          },
          err.status
        );
      }
      logger.error({ err, userId }, "frame read failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });
}
