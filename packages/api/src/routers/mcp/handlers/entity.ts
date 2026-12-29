/**
 * MCP tool handlers — entity domain.
 *
 * Split out of `adapter.ts`'s single switch (router-decomposition Wave 7).
 * Each export is a `Partial<Record<toolName, handler>>` merged into the
 * combined dispatch map in `adapter.ts`. Behavior is byte-identical to the
 * original `case` blocks — only the wrapping (switch case → object entry,
 * captured locals → `ctx` fields) changed.
 */

import { entitiesRouter as regularEntitiesRouter } from "../../entities.js";
import { createHubProtocolCallerContext } from "../../hub-protocol/utils.js";
import { attachCreatedDocument } from "../../hub-protocol/attach-created-document.js";
import { preflightAttachToEntity } from "../../../services/entity-body/body-replace-guard.js";
import {
  bodyPlacementFor,
  withPlacementWarning,
} from "../../../services/entity-body/body-placement.js";
import {
  MEDIA_HOLD_DEADLINE_MS,
  MEDIA_KINDS,
  STORE_FILE_MAX_BYTES,
} from "@synap-core/types/capability-media";
import type { MediaSource } from "../../../services/media-copy/hold-external-media.js";
import {
  db,
  eq,
  entities,
  ProfileResolutionService,
  resolveIdentity,
  extractIdentitySignals,
  signalsFromExplicit,
  UnknownIdentitySignalKeyError,
  getConnectionSpaceId,
  type IdentitySignal,
} from "@synap/database";
import { accessScopeWhere } from "../../../utils/project-scope.js";
import { AccessContext, scopedDb } from "../../../access/index.js";
import { buildIdentityResolveResponse } from "../../../utils/identity-resolve-response.js";
import {
  ok,
  requireScope,
  readReasoning,
  type McpToolContext,
  type McpHandlerMap,
} from "./shared.js";
import {
  findDocumentSiblings,
  siblingRefusal,
  withSimilarWarning,
  type DocumentSiblings,
} from "../../../services/document-siblings/find-siblings.js";
import { documentHomeFor } from "../../../services/document-home/document-home.js";
import type { ToolArgs } from "../define-tool.js";
import { toolError, fullUuidError } from "../tool-errors.js";
import { TRPCError } from "@trpc/server";
import { moveHoldToolArgs } from "../../../services/lifecycle/hold-input.js";
import {
  TITLE_HARD_MAX,
  lintTitle,
  titleTooLongReason,
} from "@synap-core/types/titles";
import { titleSourceFromProperties } from "../../hub-protocol/write-receipt.js";
import {
  requestAgentUpload,
  finalizeAgentUpload,
} from "../../../services/files/agent-upload.js";

/**
 * What became of the space a `synap_create_entity` caller asked for (ticket
 * d39eb826): `undefined` when none was asked for, or the row landed in it.
 *
 *  - a pod-wide kind stays pod-wide and is filed FOR the lens (its home,
 *    0355, set by `entities.create` from the ambient lens): that space's
 *    members see it in its lists, so no `synap_move_entities` is needed;
 *  - a space the caller cannot reach was dropped as a lens by the adapter
 *    (`verifyWorkspaceAccess`), so nothing was filed there — said, never
 *    silent;
 *  - a kind that placed itself elsewhere names where.
 */
function describePlacement(p: {
  profileSlug: string | undefined;
  requestedWorkspaceId: string | undefined;
  lensWorkspaceId: string | undefined;
  /** Where the row lives (or will); `undefined` = the door named no row. */
  entityWorkspaceId: string | null | undefined;
  entityHomeWorkspaceId: string | null;
}) {
  const { requestedWorkspaceId: asked, lensWorkspaceId: lens } = p;
  if (!asked) return undefined;
  if (!lens) {
    return {
      workspaceId: p.entityWorkspaceId ?? null,
      requestedWorkspaceId: asked,
      applied: false as const,
      note:
        `workspaceId ${asked} is not a space you are a member of, so nothing was filed there` +
        (p.entityWorkspaceId === null
          ? ": the entity lands pod-wide, readable by you only."
          : p.entityWorkspaceId
            ? `: the entity lands in workspace ${p.entityWorkspaceId}.`
            : "."),
    };
  }
  if (p.entityWorkspaceId === undefined || p.entityWorkspaceId === lens) {
    return undefined;
  }
  if (p.entityWorkspaceId === null && p.entityHomeWorkspaceId === lens) {
    return {
      workspaceId: null,
      homeWorkspaceId: lens,
      requestedWorkspaceId: asked,
      applied: true as const,
      note: `A ${p.profileSlug} is a pod-wide kind: it stays pod-wide and is filed for workspace ${lens}, so it shows in that space for its members. No synap_move_entities needed.`,
    };
  }
  return {
    workspaceId: p.entityWorkspaceId,
    requestedWorkspaceId: asked,
    applied: false as const,
    note:
      p.entityWorkspaceId === null
        ? `A ${p.profileSlug} is a pod-wide kind and this one is filed for no space, so workspaceId ${lens} only governed this write.`
        : `Its kind placed it in workspace ${p.entityWorkspaceId}, not ${lens}: workspaceId only governed this write. To move it, call synap_move_entities once it exists.`,
  };
}

/** Said to an agent deleting a record whose kind can point at its replacement (D2). */
export const SUPERSEDE_INSTEAD_HINT =
  "This kind records a replacement (supersededBy): if it stopped being true, set supersededBy with synap_update_entity instead (reversible, no review); delete only what was never true.";

/**
 * True when the entity's kind carries a `supersededBy` property. Keyed on the
 * property, never on a kind list (`services/knowledge/superseded.ts`), with
 * the same key-shape tolerance. Read through the caller's own floor.
 */
async function kindRecordsReplacement(
  entityId: string,
  userId: string
): Promise<boolean> {
  const [row] = await scopedDb(AccessContext.operator({ userId })).findMany<{
    profileId: string | null;
    workspaceId: string | null;
  }>(entities, {
    where: eq(entities.id, entityId),
    columns: { profileId: true, workspaceId: true },
  });
  if (!row?.profileId) return false;
  const props = await new ProfileResolutionService(db).getEffectiveProperties(
    row.profileId,
    row.workspaceId
  );
  return props.some(
    (p) => p.slug.toLowerCase().replace(/[-_]/g, "") === "supersededby"
  );
}

/**
 * D2: an agent retiring knowledge or a decision should supersede it, not
 * delete it. The hint for an agent's delete of such a kind; undefined for a
 * person, another kind, or a failed read (advice only: the delete goes on).
 */
async function supersedeHintFor(
  entityId: string,
  userId: string,
  agentUserId: string | undefined
): Promise<string | undefined> {
  if (!agentUserId) return undefined;
  try {
    return (await kindRecordsReplacement(entityId, userId))
      ? SUPERSEDE_INSTEAD_HINT
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The typed create door's whole answer (entity id or proposal, `writeReceipt`,
 * `placement`, `resolution`) as data. `synap_create_entity` wraps it in `ok()`;
 * `synap_capture` calls it for a payload of exactly one plain entity, so a
 * single captured entity is filed the way the typed door files it (a `create`
 * proposal on target `entity`), never as an `import.graph`.
 *
 * The caller has already checked the `mcp.write` scope and the title cap.
 */
export async function createEntityData(
  ctx: McpToolContext
): Promise<Record<string, unknown>> {
  {
    const {
      toolName,
      args,
      userId,
      apiKeyScopes,
      agentUserId,
      lensCaller,
      lensWorkspaceId,
    } = ctx;
    // `lensCaller` carries the injected `?workspaceId=` lens as the AMBIENT
    // governance workspace (see above) — without it the hub picked a random
    // membership. It is deliberately NOT passed as the input's explicit
    // `workspaceId` (that is a rung-1 placement pin and would workspace-pin
    // pod-scope kinds — the four-door bug).
    const profileSlug: string = args.profileSlug;
    // A decision from the person's answer: proposed with their words, for
    // their one tap (`cited-answer.ts`).
    let properties = args.properties;
    if (args.fromAnswer) {
      const { citedAnswerProperties, refuseCitedAnswer } =
        await import("../../../services/decisions/cited-answer.js");
      const cited =
        profileSlug === "decision"
          ? await citedAnswerProperties({
              userId,
              agentUserId,
              fromAnswer: args.fromAnswer,
            })
          : refuseCitedAnswer("FROM_ANSWER_INVALID");
      if (cited.status === "refused") return { ...cited };
      properties = { ...args.properties, ...cited.properties };
    }
    const result = await lensCaller.entities.createEntity({
      userId,
      profileSlug,
      title: args.title,
      description: args.description,
      // Long-form body → a versioned linked document (via EntityBodyService,
      // inside the entities `create` door this calls).
      // The hub input has always accepted `content`; the MCP schema could not
      // SEND it, so an agent had to make a second create_document call and
      // wire it up by hand. Forwarded here = long-text → document in ONE call.
      ...(args.content ? { content: args.content } : {}),
      properties,
      // A project-pinned MCP URL (?projectId=) auto-injects args.projectId, so
      // entities the agent creates are filed into its project focus.
      ...(args.projectId ? { projectId: args.projectId } : {}),
      // Kind + Facets: attach role-profiles in the same create call (governed
      // via entities.attachFacet on the created entity).
      ...(args.facets ? { facets: args.facets } : {}),
      // agent-key remap: the write is OWNED by the operator (userId) but
      // AUTHORED by the agent — pass agentUserId so governance proposes.
      ...(agentUserId ? { agentUserId } : {}),
      ...(args.expectedLabel !== undefined
        ? { expectedLabel: args.expectedLabel }
        : {}),
      // A retried create (its answer lost to a timeout) returns the first
      // one instead of landing twice (ticket 13a82f38). A blank key is no key.
      ...(args.idempotencyKey?.trim()
        ? { idempotencyKey: args.idempotencyKey }
        : {}),
      aiMetadata: { model: "mcp", reasoning: `MCP tool: ${toolName}` },
      // The GOVERNANCE reason, distinct from `aiMetadata.reasoning` above:
      // only this one reaches `checkPermissionOrPropose` and the reviewer.
      // `aiMetadata` is provenance ("which tool wrote this"), never a why.
      ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
    });

    // ── The write receipt (the thing MCP callers never got) ────────────────
    // REST callers have long received `writeReceipt` (truthful pending /
    // applied / partial + per-facet outcomes + warnings) and `resolution`
    // (what already exists under this name). MCP calls the tRPC procedure
    // directly, so it returned a bare id. Same shared builder, same blocks —
    // one receipt shape for every transport.
    //
    // NOT wrapped in try/catch on purpose: buildCreateEntityReceipt never
    // throws (resolution failures come back as `resolution: undefined`), and a
    // catch here would swallow the receipt it is meant to deliver.
    //
    // It also has an INTENDED side effect: same-name/different-profile matches
    // are auto-connected with a governed `same_subject` relation.
    const { buildCreateEntityReceipt } =
      await import("../../hub-protocol/write-receipt.js");
    const created = result as Record<string, unknown>;
    // The hub procedure echoes the AMBIENT governance lens it resolved (which
    // may be the membership fallback, not our injected lens) — prefer it, and
    // fall back to the URL lens. Not the entity's placement: a pod-scope kind
    // still lands pod-wide. It still governs the resolution's auto-connect.
    const governanceWorkspaceId =
      (typeof created.workspaceId === "string" ? created.workspaceId : null) ??
      lensWorkspaceId ??
      null;
    // WHERE THE ROW LANDED (or will, on a proposal), from the door itself;
    // the lens only when the door named no row. The receipt used to echo the
    // lens as `effectiveWorkspaceId`, so a note created "in" a space read as
    // filed there while it sat pod-wide (ticket d39eb826).
    const entityWorkspaceId =
      typeof created.entityWorkspaceId === "string" ||
      created.entityWorkspaceId === null
        ? created.entityWorkspaceId
        : undefined;
    const receiptWorkspaceId =
      entityWorkspaceId !== undefined
        ? entityWorkspaceId
        : governanceWorkspaceId;
    const entityHomeWorkspaceId =
      typeof created.entityHomeWorkspaceId === "string"
        ? created.entityHomeWorkspaceId
        : null;
    // The space the caller asked for, and what became of it.
    const placement = describePlacement({
      profileSlug,
      requestedWorkspaceId:
        // A blank workspaceId reads as "not given": the lens.
        args.workspaceId?.trim() ? args.workspaceId : lensWorkspaceId,
      lensWorkspaceId,
      entityWorkspaceId,
      entityHomeWorkspaceId,
    });
    const { writeReceipt, resolution } = await buildCreateEntityReceipt({
      result: created,
      profileSlug,
      effectiveWorkspaceId: governanceWorkspaceId,
      userId,
      scopes: apiKeyScopes,
      title: args.title,
      titleSource: titleSourceFromProperties(args.properties),
      ...(args.projectId ? { projectId: args.projectId } : {}),
      source: "agent",
      ...(agentUserId ? { resolvedAgentUserId: agentUserId } : {}),
    });
    return {
      ...created,
      effectiveWorkspaceId: receiptWorkspaceId,
      writeReceipt: {
        ...writeReceipt,
        effectiveWorkspaceId: receiptWorkspaceId,
      },
      ...(placement ? { placement } : {}),
      ...(resolution ? { resolution } : {}),
    };
  }
}

/**
 * `synap_delete_entity` with `entityIds`: ONE request over them all, a thin
 * door over hub `entities.deleteEntities` (services/entities/delete-pack.ts).
 * Always a proposal, for any caller.
 */
async function deleteMany(ctx: McpToolContext, ids: readonly string[]) {
  const { toolName, args, userId, agentUserId, lensCaller } = ctx;
  if (args.entityId || args.permanent === true) {
    return toolError(
      "entityIds goes alone: no entityId, and no permanent (deleting for good is asked one record at a time)."
    );
  }
  for (const id of ids) {
    const badId = fullUuidError(toolName, "entityIds", id);
    if (badId) return badId;
  }
  const reasoning = readReasoning(args);
  const result = await lensCaller.entities.deleteEntities({
    entityIds: [...ids],
    userId,
    ...(agentUserId ? { agentUserId } : {}),
    ...(reasoning ? { reasoning } : {}),
  });
  return ok({
    ...result,
    landed:
      result.status === "proposed"
        ? "Nothing is deleted yet. If the person approves, the entities are hidden (soft delete, their bodies kept), except any a person changed meanwhile; one Undo puts them all back."
        : "Nothing was filed: none of these entities can be asked for (see leftOut).",
  });
}

export const entityHandlers = {
  synap_create_entity: async (ctx) => {
    requireScope(ctx.apiKeyScopes, "mcp.write", ctx.toolName);
    // The pod refuses a title over the hard cap at `entities.create`; saying it
    // here names the length, where the nested refusal could not.
    if (ctx.args.title.length > TITLE_HARD_MAX) {
      return toolError(titleTooLongReason(ctx.args.title.length));
    }
    return ok(await createEntityData(ctx));
  },
  synap_update_entity: async (ctx) => {
    const {
      toolName,
      args,
      userId,
      apiKeyScopes,
      agentUserId,
      lensCaller,
      caller,
    } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const entityId = args.entityId;
    // BODY (long-form `content`) does NOT live on the entity row — it lives on
    // the LINKED DOCUMENT (`entities.documentId`; `documents.entityId` was
    // removed). `synap_capture`/`synap_create_entity` already accept `content`
    // and materialize it as that document, so before this the body was
    // WRITE-ONCE: creatable, readable (`synap_get_document`), never updatable.
    // Routing it here rather than adding a 23rd tool keeps ONE door for
    // "change this entity" and matches where an agent already holds an
    // entityId (it captured the entity; it never saw a documentId).
    const content = args.content;
    if (args.title !== undefined && args.title.length > TITLE_HARD_MAX) {
      return toolError(titleTooLongReason(args.title.length));
    }
    const hasEntityFields =
      args.title !== undefined ||
      args.description !== undefined ||
      args.properties !== undefined ||
      args.metadata !== undefined ||
      args.profileSlug !== undefined ||
      args.documentId !== undefined ||
      args.homeWorkspaceId !== undefined;

    let body: Record<string, unknown> | undefined;
    if (content !== undefined) {
      // 1. Resolve the linked document UNDER THE ACCESS FLOOR. `entities.get`
      //    is `podProcedure` + `entityReadVisibleWhere(ctx.userId)` — the same
      //    owner/visibility predicate `synap_get_entity` reads through. Never
      //    a bare `db.query.entities` lookup on a model-supplied id.
      const entityCallerCtx = await createHubProtocolCallerContext(
        userId,
        apiKeyScopes,
        undefined,
        undefined,
        undefined,
        agentUserId
      );
      const entityCaller = regularEntitiesRouter.createCaller(entityCallerCtx);
      const { entity } = await entityCaller.get({ id: entityId });
      const documentId = (entity as { documentId?: string | null } | null)
        ?.documentId;

      // 2. No body document yet ⇒ REFUSE, naming the door that creates AND
      //    attaches one in a single governed call. Creating it here would be a
      //    second create+attach path beside `synap_create_document`, and a
      //    silent no-op would hide the miss entirely.
      if (!documentId) {
        return toolError(
          `Entity ${entityId} has no body document, so there is nothing to update. ` +
            `Create and attach one in a single call: synap_create_document({ entityId: "${entityId}", title, content }).`
        );
      }

      // 3. An ALIAS onto the document patch door (`applyDocumentPatch`, via
      //    hub `createDocumentProposal`): one `replace_all` op, pinned to the
      //    revision read now. Governed like `synap_update_document` — an
      //    agent's full replacement is always a proposal, and it may not change
      //    a person's section or drop an embed. For a section or a sentence,
      //    `synap_update_document` with `upsert_section` / `replace_text`.
      const proposal = await caller.documents.createDocumentProposal({
        documentId,
        userId,
        ...(agentUserId ? { agentUserId } : {}),
        proposedContent: content,
        ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
      });
      body = { ...proposal };
    }

    // A content-only call must NOT also file an all-undefined entity proposal.
    if (!hasEntityFields && body) return ok({ entityId, body });

    // Same omission as create: hub `updateEntity` derives its governance lens
    // from `ctx.workspaceId`, which was always null for MCP callers.
    const result = await lensCaller.entities.updateEntity({
      entityId,
      userId,
      title: args.title,
      preview: args.description,
      // properties merges into the JSONB column; metadata is a legacy alias
      metadata: args.properties ?? args.metadata,
      // Convert to another kind (c-kind-convert): same id, links, document and
      // history; always a proposal.
      ...(args.profileSlug ? { profileSlug: args.profileSlug } : {}),
      // Re-attach an existing document as the body (B9g) — the same governed
      // `entities.update`: an agent replacing a body always proposes.
      ...(args.documentId ? { documentId: args.documentId } : {}),
      ...(args.replaceBody === true ? { replaceBody: true } : {}),
      // File a pod-wide record for a space, or clear it (finding a70f910f):
      // checked and governed by `entities.update`.
      ...(args.homeWorkspaceId !== undefined
        ? { homeWorkspaceId: args.homeWorkspaceId }
        : {}),
      ...(agentUserId ? { agentUserId } : {}),
      ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
      // Compare-and-set on the status; a stale move comes back as
      // `{ status: "conflict" }` (a result to re-plan on, not an error).
      ...(args.expectedStatus !== undefined
        ? { expectedStatus: args.expectedStatus }
        : {}),
      // A pause's hold and the move's time (W4), validated by the door.
      ...moveHoldToolArgs(args),
    });
    // The title rubric, as on create: the title is stored as sent, and this is
    // how the writer learns it should be rewritten. Kind unknown here (an
    // update names no profile), so the kind-specific rules do not apply.
    const titleLint =
      args.title !== undefined
        ? lintTitle(args.title, {
            source:
              titleSourceFromProperties(args.properties ?? args.metadata) ??
              null,
          })
        : [];
    // Two governed writes, two independent outcomes — the entity fields may
    // auto-approve while the body edit is still `proposed`. Report both rather
    // than collapsing them into one status the caller would misread.
    return ok({
      ...(result as Record<string, unknown>),
      ...(body ? { body } : {}),
      ...(titleLint.length ? { titleLint } : {}),
    });
  },
  /**
   * Delete an entity — for an agent, ALWAYS a proposal (decision B9b).
   *
   * A thin door over hub `entities.deleteEntity` → `entities.delete`, the SAME
   * governed soft delete the Hub REST `DELETE /entities/:id` door uses. Nothing
   * here decides "propose": the DESTRUCTIVE_ACTIONS floor (rung 2.5 in
   * `decideAgentPolicy`) proposes every agent delete and no rule can widen it,
   * and the MCP attribution gate (`shouldRejectUnattributedWrite`) makes every
   * MCP write an agent's. On approval the row gets `deletedAt` (its body
   * document is kept) and the reviewer can undo it (`proposals.revert`,
   * restore-delete). The hard delete (`adminDelete`, tRPC `documents.delete`)
   * is never reachable from here.
   */
  synap_delete_entity: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId, lensCaller } =
      ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    if (args.entityIds?.length) return deleteMany(ctx, args.entityIds);
    const entityId = args.entityId;
    // The input takes "" or nothing: refused here with a plain sentence.
    if (!entityId) {
      return toolError("entityId is required.");
    }
    const badId = fullUuidError(toolName, "entityId", entityId);
    if (badId) return badId;
    const reasoning = readReasoning(args);
    // Delete for good (founder decision 3): the same door files an
    // `entity/purge` request instead, always a proposal.
    const permanent = args.permanent === true;
    let result: { status: string } & Record<string, unknown>;
    try {
      result = (await lensCaller.entities.deleteEntity({
        entityId,
        userId,
        ...(agentUserId ? { agentUserId } : {}),
        ...(reasoning ? { reasoning } : {}),
        ...(permanent ? { permanent: true } : {}),
      })) as { status: string } & Record<string, unknown>;
    } catch (err) {
      if (err instanceof TRPCError && err.code === "NOT_FOUND") {
        // Nothing here can tell "already deleted" from "not visible to this
        // key" from "another pod": say all three, and that a retry is futile.
        return toolError(
          `Entity not found: ${entityId}. It is already deleted, not visible to this key, or belongs to another pod. ` +
            `Retrying this id will fail the same way. Check it with synap_get_entity; if a delete may already be pending, look in synap_list_proposals.`
        );
      }
      throw err;
    }
    if (permanent) {
      return ok({
        entityId,
        ...result,
        landed:
          "Nothing is deleted yet. If the person approves, the entity and its documents are deleted for good: there is no undo.",
      });
    }
    const supersedeHint = await supersedeHintFor(entityId, userId, agentUserId);
    // Say what landed: a proposal deleted nothing yet; a completed call (only
    // a non-agent principal reaches it) soft-deleted the row.
    return ok({
      entityId,
      ...result,
      ...(supersedeHint ? { supersedeHint } : {}),
      landed:
        result.status === "proposed"
          ? "Nothing is deleted yet. If the person approves, the entity is hidden (soft delete, its body kept) and they can undo it from the proposal."
          : "The entity is hidden (soft delete, its body kept); it can be restored.",
    });
  },
  /**
   * Up to 500 entity updates in ONE governed call (R1) — a thin door over hub
   * `entities.updateEntities` (services/entities/update-entities.ts), through
   * the same lens as `synap_update_entity`. Per-item governance; the items
   * that need review ride ONE pack. The hub re-validates with the strict zod
   * schema, so an unknown patch field is a 400, never dropped.
   */
  synap_update_entities: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId, lensCaller } =
      ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const reasoning = readReasoning(args);
    const result = await lensCaller.entities.updateEntities({
      userId,
      ...(agentUserId ? { agentUserId } : {}),
      // The input's loose item shape onto the hub's (it re-validates strictly).
      items: args.items as Array<{
        id: string;
        patch: Record<string, unknown>;
        expected?: { title?: string | null };
      }>,
      ...(args.validate !== undefined ? { validate: args.validate } : {}),
      ...(args.idempotencyKey !== undefined
        ? { idempotencyKey: args.idempotencyKey }
        : {}),
      ...(reasoning ? { reasoning } : {}),
    });
    return ok(result);
  },
  synap_create_document: async (ctx) => {
    const {
      toolName,
      args,
      userId,
      apiKeyScopes,
      agentUserId,
      sessionId,
      caller,
      requestedWorkspaceId,
      lensWorkspaceId,
    } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // `type`: `markdown` (the door's default) or `html`, a page pod admin runs
    // at /open/<id> (the input's enum refuses any other).
    const attachEntityId = args.entityId;
    // An entity's body is read as markdown on Relay and the desktop; a page
    // runs only at /open/<id>. Refused before anything is written. An HTML
    // artifact FOR an entity is attached instead (`attachTo`, below).
    if (args.type === "html" && attachEntityId) {
      throw new Error(
        'A `type: "html"` page is not an entity\'s body (`entityId`; a body is read as markdown): pass `attachTo: {kind: "entity", id}` to attach the page to the entity as one of its surfaces.'
      );
    }
    // A new version of a document is an EDIT, never a new document: a title
    // that is another version of a document the person has is refused before
    // anything is written (`document-siblings/`). `whyNew` says it is another
    // document. Markdown only: a page may be generated from its document, and
    // a link has no body to edit.
    const checksSiblings = args.type !== "html" && args.url === undefined;
    const whyNew = args.whyNew?.trim() || null;
    const siblingsIn = async (
      space: () => Promise<string | null | undefined>,
      session: string | null | undefined
    ): Promise<DocumentSiblings> =>
      checksSiblings && !whyNew
        ? findDocumentSiblings({
            userId,
            agentUserId,
            title: args.title,
            sessionId: session,
            space,
            forAnObject: !!attachEntityId || args.attachTo !== undefined,
          })
        : { same: [], similar: [] };
    // An error reply, so a caller's idempotency key is not spent on it.
    const refuseSibling = (existing: DocumentSiblings["same"]) => ({
      ...ok(siblingRefusal(existing)),
      isError: true,
    });
    const said = readReasoning(args) ?? "Created via MCP";
    const reasoning = whyNew ? `${said} (A new document: ${whyNew})` : said;
    // A document FOR one object (`attachTo`): the surface door makes it and
    // attaches it in one governed act. Kept apart from
    // `entityId`, the entity's ONE body.
    if (args.attachTo !== undefined) {
      if (attachEntityId) {
        throw new Error(
          "Pass `entityId` (the entity's one body) or `attachTo` (one more surface on an object), not both."
        );
      }
      const { createSurface } =
        await import("../../../services/surfaces/create.js");
      const { anchorWorkspaceId } =
        await import("../../../services/surfaces/attach.js");
      // A key bound to one space makes surfaces in that space only (H3).
      const { surfaceKeyRefusal } =
        await import("../../../services/surfaces/key-binding.js");
      const offKey = await surfaceKeyRefusal({
        keyWorkspaceId: ctx.keyWorkspaceId,
        userId,
        anchor: args.attachTo,
        bodyWorkspaceId: requestedWorkspaceId,
      });
      if (offKey) throw new Error(offKey.error);
      const anchor = args.attachTo;
      const siblings = await siblingsIn(
        // Where the surface door stores the body.
        async () => requestedWorkspaceId ?? (await anchorWorkspaceId(anchor)),
        sessionId ?? (anchor.kind === "session" ? anchor.id : null)
      );
      if (siblings.same.length > 0) return refuseSibling(siblings.same);
      const outcome = (await createSurface(
        {
          userId,
          agentUserId: agentUserId ?? null,
          sessionId: sessionId ?? null,
          reasoning,
          door: toolName,
        },
        {
          anchor,
          body: args.type === "html" ? "html" : "document",
          title: args.title,
          spec: {
            ...(args.content !== undefined ? { content: args.content } : {}),
            ...(args.url !== undefined ? { url: args.url } : {}),
            // An html page's declared reads: the surface door checks them
            // with the HTML page door's checks (they were dropped here).
            ...(args.reads !== undefined ? { reads: args.reads } : {}),
            ...(requestedWorkspaceId
              ? { workspaceId: requestedWorkspaceId }
              : {}),
          },
        }
      )) as unknown as Record<string, unknown>;
      if (outcome.status === "refused" || outcome.status === "denied") {
        throw new Error(String(outcome.error ?? outcome.reason));
      }
      return ok(withSimilarWarning(outcome, siblings.similar));
    }
    const replaceBody = args.replaceBody === true;
    // Refuse an attach that would replace a body BEFORE the document exists,
    // and file the body where its entity lives (a part follows its whole).
    const placement = attachEntityId
      ? bodyPlacementFor(
          await preflightAttachToEntity({
            entityId: attachEntityId,
            userId,
            replaceBody,
          }),
          requestedWorkspaceId,
          { keyType: ctx.keyType, keyWorkspaceId: ctx.keyWorkspaceId }
        )
      : undefined;
    // The connection's own space, filled in for a call that named none, is a
    // focus: the space of the work comes first (`document-home.ts`).
    const keyBound = ctx.keyType === "service" && !!ctx.keyWorkspaceId;
    const filledIn =
      !keyBound &&
      ctx.confinedWorkspaceId !== undefined &&
      ctx.confinedWorkspaceId === getConnectionSpaceId();
    const named = filledIn ? undefined : ctx.confinedWorkspaceId;
    // Confined workspace (service-key clamp) — not the raw model-supplied id;
    // a body takes its entity's space instead (`bodyPlacementFor`).
    const workspaceId = placement
      ? placement.workspaceId
      : (named ?? (args.workspaceId === null ? null : undefined));
    const siblings = await siblingsIn(
      // Where the hub door will store it, by the same rule.
      async () =>
        (
          await documentHomeFor({
            userId,
            agentUserId,
            named: workspaceId,
            sessionId,
            focus: requestedWorkspaceId,
          })
        ).workspaceId,
      sessionId
    );
    if (siblings.same.length > 0) return refuseSibling(siblings.same);
    const result = await caller.documents.createDocument({
      userId,
      // Idempotency: a retry with the same key/content returns the prior doc.
      idempotencyKey: args.idempotencyKey,
      workspaceId,
      ...(requestedWorkspaceId
        ? { focusWorkspaceId: requestedWorkspaceId }
        : {}),
      title: args.title,
      content: args.content ?? "",
      // The same door diagnoses an html page and puts what will not run in
      // the receipt's `warnings`.
      ...(args.type ? { type: args.type } : {}),
      // External reference: a URL to a file/page the agent has (but no bytes
      // to upload). Creates a reference document (storageKey NULL) — the
      // agent-appropriate "here's a file" path when there's no local binary.
      ...(args.url ? { url: args.url } : {}),
      // The agent's own words win over the machine string.
      reasoning,
      ...(agentUserId ? { agentUserId } : {}),
      ...(args.expectedLabel !== undefined
        ? { expectedLabel: args.expectedLabel }
        : {}),
      // The living document's scope / bound refresher (0387): read and
      // floored by the hub door; a malformed one is refused there.
      ...(args.scope !== undefined ? { scope: args.scope } : {}),
      ...(args.refreshAutomationId !== undefined
        ? { refreshAutomationId: args.refreshAutomationId }
        : {}),
      // An html page's declared reads: checked and stored by the hub door.
      ...(args.reads !== undefined ? { reads: args.reads } : {}),
    });
    // ATTACHMENT (the description used to claim it without doing it). The
    // link lives on `entities.documentId` — `documents.entityId` was removed —
    // so it is a separate GOVERNED entity update through the regular entities
    // router, not a side effect of the document write.
    // OUTPUT LEDGER: recorded inside `documents.createDocument` (the hub door
    // this call goes through), so MCP and the IS REST door share one producer.
    const receipt = withSimilarWarning(result, siblings.similar);
    if (!attachEntityId) return ok(receipt);
    return ok(
      withPlacementWarning(
        await attachCreatedDocument({
          created: receipt,
          entityId: attachEntityId,
          replaceBody,
          userId,
          scopes: apiKeyScopes,
          // Membership-gated lens, never the raw model-supplied id — this ctx
          // drives a GOVERNED entity update (see the SECURITY note on lensCaller).
          workspaceId: lensWorkspaceId,
          sessionId,
          ...(agentUserId ? { agentUserId } : {}),
          reasoning: `Attach document created via MCP tool: ${toolName}`,
        }),
        placement
      )
    );
  },
  /**
   * Edit a document with ops — THE agent document edit door
   * (`applyDocumentPatch`, via hub `patchDocument`). The refusals (stale
   * base, ambiguous `replace_text`, a person's section, embed removal) come
   * back as errors whose message says what to do next.
   */
  synap_update_document: async (ctx) => {
    const { toolName, args, apiKeyScopes, agentUserId, caller } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const result = await caller.documents.patchDocument({
      documentId: args.documentId,
      ...(agentUserId ? { agentUserId } : {}),
      ...(args.baseRevision !== undefined
        ? { baseRevision: args.baseRevision }
        : {}),
      // The input's loose op shape onto the hub door's op union.
      ops: args.ops as never,
      ...(args.allow_removing_embeds === true
        ? { allowRemovingEmbeds: true }
        : {}),
      ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
    });
    return ok(result);
  },
  /**
   * Step 1 of the large-file lane (D10/L1): a signed PUT URL + an upload token
   * bound to this user + agent + session. Same presigned lane as the REST/Hub
   * `/uploads` doors; `synap_store_file({uploadToken})` finalizes.
   */
  synap_request_upload: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId, sessionId } =
      ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const ticket = await requestAgentUpload({
      userId,
      agentUserId,
      // The CONFINED workspace (service-key clamp), never a raw model id;
      // the service write-checks it.
      workspaceId: ctx.requestedWorkspaceId,
      filename: args.filename.trim(),
      mimeType: args.mimeType.trim(),
      size: args.size,
      ...(sessionId ? { sessionId } : {}),
    });
    if (!ticket.ok) throw new Error(ticket.error);
    const { ok: _ok, ...rest } = ticket;
    return ok(rest);
  },
  synap_store_file: async (ctx) => {
    const {
      toolName,
      args,
      userId,
      apiKeyScopes,
      agentUserId,
      sessionId,
      keyType,
      keyWorkspaceId,
      requestedWorkspaceId,
    } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // Large-file lane, step 3: the bytes were PUT to the URL from
    // `synap_request_upload`. Finalize through the shared presigned door with
    // the same governance as the inline path below (attach gate / governed
    // create, `proposed` is normal, session artifact on a real write). Before
    // the rate limit: the service applies the same bucket itself.
    // A blank token is no token (the input accepts "").
    if (args.uploadToken?.trim()) {
      if (
        args.content !== undefined ||
        args.contentBase64 !== undefined ||
        args.sourceUrl !== undefined
      ) {
        throw new Error(
          "Provide either `uploadToken` or `content`/`contentBase64`/`sourceUrl`, not both."
        );
      }
      const fin = await finalizeAgentUpload({
        userId,
        agentUserId,
        scopes: apiKeyScopes,
        keyType,
        keyWorkspaceId,
        uploadToken: args.uploadToken.trim(),
        ...(args.title?.trim() ? { title: args.title.trim() } : {}),
        ...(args.attachToEntityId?.trim()
          ? { attachToEntityId: args.attachToEntityId.trim() }
          : {}),
        // An explicit/derived handle on THIS call wins; otherwise the service
        // uses the session the upload was requested in.
        ...(sessionId ? { sessionId } : {}),
        ...(args.expectedLabel !== undefined
          ? { expectedLabel: args.expectedLabel }
          : {}),
      });
      if (!fin.ok) throw new Error(fin.error);
      const { ok: _ok, ...rest } = fin;
      return ok(rest);
    }
    // Exactly ONE of content (UTF-8 text) | contentBase64 (binary) |
    // sourceUrl (the pod fetches it: an agent with no disk keeps a generated
    // image as a file, report 630ff4f7).
    const hasText = args.content !== undefined;
    const hasBase64 = args.contentBase64 !== undefined;
    const sourceUrl = args.sourceUrl?.trim() || undefined;
    if (Number(hasText) + Number(hasBase64) + Number(!!sourceUrl) !== 1) {
      throw new Error(
        "Provide exactly one of `content` (UTF-8 text), `contentBase64` (binary) or `sourceUrl` (an https URL the pod downloads)."
      );
    }
    const filename = args.filename?.trim() || undefined;
    const mimeType = args.mimeType?.trim() || undefined;
    const { holdExternalMedia, heldMediaFailureSentence } =
      await import("../../../services/media-copy/hold-external-media.js");
    let source: MediaSource;
    if (sourceUrl) {
      // The one door for outside media fetches it (https on every hop,
      // public addresses only, the kind's byte ceiling, the served type
      // checked against a declared one).
      source = {
        url: sourceUrl,
        ...(mimeType ? { mime: mimeType } : {}),
        ...(filename ? { name: filename } : {}),
      };
    } else {
      if (!filename) throw new Error("filename is required.");
      if (!mimeType) throw new Error("mimeType is required.");
      const buffer =
        args.content !== undefined
          ? Buffer.from(args.content, "utf-8")
          : // Exactly one of the three was given (checked above).
            Buffer.from(args.contentBase64!, "base64");
      if (buffer.length === 0) throw new Error("Decoded file is empty.");
      source = { bytes: buffer, mime: mimeType, name: filename };
    }

    // Use the CONFINED workspace (service-key clamp), never a raw model id.
    // A store needs a concrete workspace for the storage path + membership.
    if (!requestedWorkspaceId) {
      throw new Error(
        "workspaceId is required (none was supplied or accessible to your key)."
      );
    }
    // Blank reads as not given (the input accepts "").
    const title = args.title?.trim() || undefined;
    const attachToEntityId = args.attachToEntityId?.trim() || undefined;

    // ONE call to the one door: the files rate-limit bucket, the bytes, the
    // per-person ledger (the same bytes stored twice are ONE file), the
    // governed create (`proposed` is normal) or, with `attachToEntityId`, the
    // governed attach of the bytes as provenance, and the session artifact on
    // a real write. The declared slot (`expectedLabel`) reaches both the gate
    // and the artifact.
    const report = await holdExternalMedia({
      sources: [source],
      actor: {
        userId,
        workspaceId: requestedWorkspaceId,
        ...(agentUserId ? { agentUserId } : {}),
        scopes: apiKeyScopes,
        sessionId: sessionId ?? null,
        keyType: keyType ?? null,
        keyWorkspaceId: keyWorkspaceId ?? null,
        ...(args.expectedLabel ? { expectedLabel: args.expectedLabel } : {}),
      },
      origin: { kind: "agent-store" },
      // Every kind; the bytes under THE per-type table (C4), narrowed by
      // store_file's own cap: buffered files (inline, or a URL not declared
      // `video/*`) up to the buffered bound (10 MB), a URL declared `video/*`
      // streamed up to STORE_FILE_MAX_BYTES (100 MB). The call waits at most
      // MEDIA_HOLD_DEADLINE_MS.
      policy: { kinds: MEDIA_KINDS, maxBytes: STORE_FILE_MAX_BYTES },
      deadlineMs: MEDIA_HOLD_DEADLINE_MS,
      as: attachToEntityId
        ? {
            kind: "source-of",
            entityId: attachToEntityId,
            ...(title ? { title } : {}),
          }
        : { kind: "file", ...(title ? { title } : {}) },
    });
    const item = report.items[0]!;
    if (item.status === "failed") {
      throw new Error(
        `Could not store the file: ${heldMediaFailureSentence(item)}.` +
          (item.reason === "too_large"
            ? " For a bigger file, call `synap_request_upload`, PUT the bytes, then `synap_store_file({uploadToken})`."
            : "")
      );
    }
    if (attachToEntityId) {
      return ok({
        entityId: attachToEntityId,
        documentId: item.documentId,
        status: item.status === "proposed" ? "proposed" : "attached",
        ...(item.proposalId ? { proposalId: item.proposalId } : {}),
        ...(item.reviewUrl ? { reviewUrl: item.reviewUrl } : {}),
      });
    }
    if (item.status === "proposed") {
      return ok({
        proposalId: item.proposalId,
        documentId: item.documentId,
        status: "proposed",
        reviewUrl: item.reviewUrl,
      });
    }
    return ok({
      fileEntityId: item.fileEntityId,
      documentId: item.documentId,
      // `reused`: a file of yours already held these exact bytes.
      status: item.status === "reused" ? "reused" : "created",
    });
  },
  synap_remember_fact: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId, lensCaller } =
      ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // GOVERNED: a fact about the user is a `user_observation` entity now, not
    // an ungoverned `knowledge_facts` row. AI-INFERRED → proposed;
    // `userStated: true` → auto-approved (the policy rung reads
    // `uo_validated`). `lensCaller` carries the workspace lens + agent
    // identity + session handle, exactly like create_entity.
    const { rememberFact } =
      await import("../../../services/knowledge/remember-fact.js");
    // `category`: the input's enum refuses an off-enum value with the allowed
    // ones (decision fa6c8833: never a silent fall back to the default).
    const result = await rememberFact({
      // Idempotency: a repeated fact within the door's window returns the
      // prior factId instead of a second governed write + recall row.
      idempotencyKey: args.idempotencyKey,
      caller: lensCaller,
      // NEVER `args.userId`: the hub `createEntity` trusts `input.userId`, so a
      // model-supplied one would mint an entity + proposal owned by another
      // user. The API key already identifies the caller.
      userId,
      fact: args.fact,
      ...(args.confidence !== undefined ? { confidence: args.confidence } : {}),
      ...(args.category ? { category: args.category } : {}),
      ...(args.userStated === true ? { userStated: true } : {}),
      ...(agentUserId ? { agentUserId } : {}),
    });
    return ok(result);
  },
  synap_link_entities: async (ctx) => {
    const {
      toolName,
      args,
      userId,
      apiKeyScopes,
      agentUserId,
      caller,
      requestedWorkspaceId,
    } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // Placement + governance workspace are DERIVED from the two endpoints (rung
    // 4 — relational gravity) inside relations.create. We no longer fabricate an
    // arbitrary `getUserMemberWorkspaceIds()[0]` (the latent wrong-placement bug —
    // that filed the edge into a random workspace the user happened to be first
    // in). The confined lens (requestedWorkspaceId — the service-key clamp) is
    // passed ONLY when present so a bound key stays pinned; absent → the door
    // derives from the endpoints' shared lens.
    const result = await caller.relations.createRelation({
      userId,
      ...(requestedWorkspaceId ? { workspaceId: requestedWorkspaceId } : {}),
      sourceEntityId: args.sourceEntityId,
      targetEntityId: args.targetEntityId,
      // `relates_to` — NOT `related`. The default must name a relation def that
      // actually exists: `relations.createRelation` requires a `relation_defs`
      // row for the slug, and `related` is not one of the 22 pod-wide defaults
      // (`database/src/utils/default-relation-defs.ts`) — so every type-omitting
      // link call used to 400, silently blocking agent-authored graph edges.
      // (`||`: a blank type reads as not given.)
      type: args.type || "relates_to",
      ...(agentUserId ? { agentUserId } : {}),
      ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
    });
    return ok(result);
  },
  synap_attach_facet: async (ctx) => {
    const {
      toolName,
      args,
      userId,
      apiKeyScopes,
      agentUserId,
      lensCaller,
      requestedWorkspaceId,
    } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // lensCaller: the hub facet procs derive their governance workspace from
    // ctx.workspaceId, which was always null for MCP callers (same omission
    // as create/update — the explicit `workspaceId` below is the FACET lens,
    // not the governance one).
    const result = await lensCaller.entities.attachFacet({
      userId,
      entityId: args.entityId,
      profileSlug: args.facetSlug,
      ...(args.properties ? { properties: args.properties } : {}),
      // Confined facet lens (service-key clamp) — a bound key can only scope
      // the facet to its own workspace.
      ...(requestedWorkspaceId ? { workspaceId: requestedWorkspaceId } : {}),
      ...(args.contextEntityId
        ? { contextEntityId: args.contextEntityId }
        : {}),
      ...(agentUserId ? { agentUserId } : {}),
      ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
    });
    // The role is already worn: the door wrote nothing and filed nothing.
    if (result.status === "exists") {
      return ok({
        ...result,
        hint: "Use synap_update_facet with this facetId to change the role's fields.",
      });
    }
    return ok(result);
  },
  synap_detach_facet: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId, lensCaller } =
      ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // The one-door detach is keyed by facetId. Accept a facetId directly (the
    // handle attach returns), or resolve entityId + facetSlug → facetId via the
    // entity's live facets (the ergonomic form an agent knows), then detach
    // through the SAME governed door — a lookup before the door, not a bypass.
    const target = await resolveLiveFacetId(ctx, "detach");
    if ("refusal" in target) return ok(target.refusal);
    const { facetId } = target;
    // lensCaller: same governance-lens omission as attachFacet above.
    const result = await lensCaller.entities.detachFacet({
      userId,
      facetId,
      ...(agentUserId ? { agentUserId } : {}),
      ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
    });
    return ok(result);
  },
  synap_update_facet: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId, lensCaller } =
      ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // The fields of a role the entity ALREADY wears. `synap_update_entity`
    // writes the entity's own properties and `synap_attach_facet` on a worn
    // role writes nothing, so without this door an agent could not change a
    // role's fields at all. Resolved like detach (facetId, or entityId +
    // facetSlug), then written ONLY through the one facet door
    // (`entities.updateFacet`: partial merge, governed, may return `proposed`).
    const properties = args.properties;
    // The input takes `{}`; an empty change is refused here.
    if (Object.keys(properties).length === 0) {
      return toolError(
        "Provide `properties`: the role fields to change (merged into the role's current fields)."
      );
    }
    const target = await resolveLiveFacetId(ctx, "update");
    if ("refusal" in target) return ok(target.refusal);
    const { facetId } = target;
    // lensCaller: same governance-lens omission as attachFacet above.
    const result = await lensCaller.entities.updateFacet({
      userId,
      facetId,
      properties,
      // When `properties` carries the role's lifecycle status, the door moves
      // it through the status door with this compare-and-set (the door's own
      // contract; omitted = not sent).
      ...(args.expectedStatus !== undefined
        ? { expectedStatus: args.expectedStatus }
        : {}),
      ...(agentUserId ? { agentUserId } : {}),
      ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
    });
    return ok({ facetId, ...result });
  },
  synap_resolve_identity: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes } = ctx;
    requireScope(apiKeyScopes, "mcp.read", toolName);
    // Read-only identity pre-check via the ONE matcher. Same call the REST
    // /identity/resolve route makes — resolved here directly (no HTTP hop),
    // mirroring how synap_get_entity uses the entities router in-process.
    // Explicit atoms via the ONE shared mapper (same as the REST route), plus
    // any mined from the draft property bag (richest lookup).
    let explicit: IdentitySignal[];
    try {
      explicit = signalsFromExplicit(args.signals);
    } catch (err) {
      // A key this door does not know is refused, never silently dropped.
      if (err instanceof UnknownIdentitySignalKeyError) {
        return toolError(err.message);
      }
      throw err;
    }
    const signals: IdentitySignal[] = [
      ...explicit,
      ...extractIdentitySignals(args.properties, { kind: args.kindSlug }),
    ];

    const resolution = await resolveIdentity(db, {
      userId,
      kindSlug: args.kindSlug,
      name: args.title,
      signals,
      // Identity is global (a subject exists once pod-wide) → scope the weak
      // path to the caller's READ floor (owner-gated NULL + facet-lens), never
      // bare userVisibleWhere (which admits pod-wide NULL-ws entities to all →
      // weak candidates would leak another tenant's private entity title).
      userScope: accessScopeWhere({
        workspaceIdColumn: entities.workspaceId,
        entityIdColumn: entities.id,
        ownerColumn: entities.userId,
        userId,
        facetLens: true,
      }),
      limit: 10,
    });

    // Cross-user content scoping lives in the shared response builder (the
    // one door for both this tool and the Hub REST /identity/resolve route).
    // Pass `signals` so it also surfaces pending in-flight duplicates —
    // resolve_identity is the pre-create check, exactly where a caller must
    // learn "you already have this in your pending queue" before minting one.
    return ok(await buildIdentityResolveResponse(resolution, userId, signals));
  },
} satisfies McpHandlerMap;

/**
 * The facet a role write targets: `args.facetId` (the handle attach returns),
 * or `args.entityId` + `args.facetSlug` resolved against the entity's live
 * facets — the ergonomic form an agent knows. A lookup BEFORE the governed door
 * (`detachFacet` / `updateFacet`), never a write and never a bypass. Same rules
 * for both verbs: no match, or more than one live facet of that role (the role
 * worn in several workspace lenses), is a refusal naming what to pass.
 */
async function resolveLiveFacetId(
  ctx: McpToolContext<
    ToolArgs<"synap_detach_facet"> | ToolArgs<"synap_update_facet">
  >,
  verb: "detach" | "update"
): Promise<{ facetId: string } | { refusal: Record<string, unknown> }> {
  const { args, userId, apiKeyScopes, agentUserId } = ctx;
  const explicit = args.facetId;
  if (explicit) return { facetId: explicit };
  const { entityId, facetSlug } = args;
  if (!entityId || !facetSlug) {
    return {
      refusal: {
        error: `Provide facetId, or entityId + facetSlug, to ${verb} a facet`,
      },
    };
  }
  const entityCallerCtx = await createHubProtocolCallerContext(
    userId,
    apiKeyScopes,
    args.workspaceId || undefined,
    undefined,
    undefined,
    agentUserId
  );
  const entityCaller = regularEntitiesRouter.createCaller(entityCallerCtx);
  const entityResult = await entityCaller.get({
    id: entityId,
    includeProfile: true,
    ...(args.workspaceId ? { workspaceId: args.workspaceId } : {}),
  });
  const facets =
    (
      entityResult as {
        facets?: Array<{
          facet: { id: string; workspaceId: string | null };
          profile: { slug?: string };
        }>;
      }
    ).facets ?? [];
  const matches = facets.filter((f) => f.profile?.slug === facetSlug);
  if (matches.length === 0) {
    return {
      refusal: { error: `No live '${facetSlug}' facet on entity ${entityId}` },
    };
  }
  if (matches.length > 1) {
    // Same role attached in more than one workspace lens — picking the first
    // would write a nondeterministic one, and the proposal card keys on the
    // opaque facetId so a reviewer wouldn't catch it. Make the caller choose:
    // pass workspaceId to narrow the lens, or the exact facetId.
    return {
      refusal: {
        error: `Entity ${entityId} carries ${matches.length} live '${facetSlug}' facets — pass workspaceId or an explicit facetId`,
        candidates: matches.map((f) => ({
          facetId: f.facet.id,
          workspaceId: f.facet.workspaceId,
        })),
      },
    };
  }
  return { facetId: matches[0].facet.id };
}
