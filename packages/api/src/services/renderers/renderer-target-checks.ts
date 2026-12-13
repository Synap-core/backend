/**
 * Renderer targets — what the doors CHECK before a binding is gated, and the
 * ONE reader per store that answers "what is bound here now".
 *
 * Every door that binds a renderer to a target (Hub `profiles.setRenderer`,
 * MCP `synap_promote_cell_to_renderer`) runs the same three checks BEFORE it
 * files a proposal, so a person never approves a binding that cannot serve:
 *
 *   1. the slot and scope are valid for the target kind (`rendererTargetProblem`);
 *   2. a per-object target is an object the caller can open, of that kind
 *      (`resolveObjectKind`, the one id → kind prober);
 *   3. the cell exists: a built-in renderable, an active stored cell in scope,
 *      or a cell still awaiting review in a `cell/define` proposal (the
 *      create-then-bind loop files both before either is approved).
 */

import {
  and,
  db,
  eq,
  isNull,
  or,
  proposals,
  widgetDefinitions,
  getEffectiveCapabilityRenderer,
  ProfileResolutionService,
  userVisibleWhere,
} from "@synap/database";
import type { RendererRef } from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import { isBuiltinRenderableKey } from "@synap-core/types/renderables";
import { TRPCError } from "@trpc/server";

import { resolveObjectKind } from "../diagnose/resolve-object-kind.js";
import { authoredByUser } from "../agent-identity-service.js";
import { cellTypeKeysFor } from "../cells/define-cell.js";
import {
  SLOT_TO_CONTENT_KIND,
  type RendererSlot,
} from "../profiles/renderer-slots.js";
import {
  RENDERER_TARGETS,
  bindingProjectFor,
  bindingSubjectKindFor,
  perObjectTargetOfSubjectKind,
  rendererTargetProblem,
  type RendererStore,
  type RendererTarget,
} from "./renderer-targets.js";

/**
 * Frame definitions are registered directly. Iframe widgets resolve through the
 * generic (sandboxed) iframe host.
 *
 * `"native"` is kept in the branch below deliberately, and NOT because native is
 * sandboxed — it never was. The renderer has been removed, but legacy rows still
 * carry `renderer_type = 'native'`. Mapping them to the sandboxed iframe host is
 * the fail-SAFE degradation: such a row has no `rendererSource`, so it renders an
 * init error instead of executing anything. Do not "fix" this by routing native
 * anywhere that runs code. See NATIVE_RENDERER_REJECTED in
 * `routers/widget-definitions.ts`.
 */
export function buildCellRendererRef(
  cellKey: string,
  props?: Record<string, unknown>,
  rendererType?: string | null
): RendererRef {
  if (rendererType === "iframe" || rendererType === "native") {
    return {
      kind: "cell",
      cellKey: "iframe-widget",
      props: { typeKey: cellKey, ...(props ?? {}) },
    };
  }
  return { kind: "cell", cellKey, props: props ?? {} };
}

/** The stored cell rows for `cellKey` in this scope: this space's, then pod-wide. */
async function storedCellRows(cellKey: string, workspaceId: string | null) {
  return db
    .select({
      workspaceId: widgetDefinitions.workspaceId,
      rendererType: widgetDefinitions.rendererType,
      isActive: widgetDefinitions.isActive,
    })
    .from(widgetDefinitions)
    .where(
      and(
        eq(widgetDefinitions.typeKey, cellKey),
        workspaceId
          ? or(
              eq(widgetDefinitions.workspaceId, workspaceId),
              isNull(widgetDefinitions.workspaceId)
            )
          : isNull(widgetDefinitions.workspaceId)
      )
    );
}

/**
 * The ref a door binds for `cellKey` — the stored row's renderer type decides
 * whether it mounts directly or through the sandboxed iframe host.
 */
export async function cellRendererRefFor(
  cellKey: string,
  props: Record<string, unknown> | undefined,
  workspaceId: string | null
): Promise<RendererRef> {
  const rows = await storedCellRows(cellKey, workspaceId);
  const row =
    rows.find((r) => r.workspaceId !== null) ??
    rows.find((r) => r.workspaceId === null);
  return buildCellRendererRef(cellKey, props, row?.rendererType);
}

/**
 * Refuse a cell that does not exist. Accepted: a built-in renderable, an
 * ACTIVE stored cell in this scope (a space's own row shadows a pod-wide one),
 * or a cell a `cell/define` proposal the caller can see is still waiting to
 * create — binding it is the second half of the create-then-bind loop, and the
 * two proposals are reviewed together.
 */
export async function assertCellBindable(input: {
  cellKey: string;
  workspaceId: string | null;
  userId: string;
}): Promise<void> {
  const { cellKey, workspaceId, userId } = input;
  if (isBuiltinRenderableKey(cellKey)) return;

  const rows = await storedCellRows(cellKey, workspaceId);
  const row =
    rows.find((r) => r.workspaceId !== null) ??
    rows.find((r) => r.workspaceId === null);
  if (row?.isActive) return;
  if (row && !row.isActive) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Cell '${cellKey}' is switched off. Turn it back on before binding it as a renderer.`,
    });
  }

  const pending = await db
    .select({ data: proposals.data })
    .from(proposals)
    .where(
      and(
        eq(proposals.targetType, "cell"),
        eq(proposals.status, ProposalStatus.PENDING),
        or(
          userVisibleWhere(proposals.workspaceId, userId),
          authoredByUser(userId)
        )
      )
    )
    .limit(200);
  const awaitingReview = pending.some(({ data }) => {
    const inner = ((data as Record<string, unknown> | null)?.data ??
      {}) as Record<string, unknown>;
    if (typeof inner.name !== "string" || inner.name === "") return false;
    const typeKey =
      typeof inner.typeKey === "string" && inner.typeKey !== ""
        ? inner.typeKey
        : undefined;
    return cellTypeKeysFor(inner.name, typeKey).includes(cellKey);
  });
  if (awaitingReview) return;

  throw new TRPCError({
    code: "BAD_REQUEST",
    message:
      `No cell '${cellKey}' exists here. Create it first with synap_create_cell ` +
      `(its key is 'generated:<name-slug>'), or pick one from synap_list_cells.`,
  });
}

/**
 * Refuse a per-object target the caller cannot open, or that is not the kind
 * it claims. Returns the object's own workspace (`null` = pod-wide) and the
 * `subject_kind` its binding is stored under (`bindingSubjectKindFor`: a
 * home's is the kind its id opened as, `workspace` or `project`). A target
 * that names a whole kind (`profile`) has nothing to resolve.
 */
export async function assertRendererTargetVisible(
  target: RendererTarget,
  userId: string
): Promise<{ workspaceId: string | null; subjectKind: string }> {
  if (target.kind === "profile") {
    return { workspaceId: null, subjectKind: target.slug };
  }
  const expected: readonly string[] = RENDERER_TARGETS[target.kind].openAs;
  const resolved = await resolveObjectKind(target.id, userId);
  const sameKind =
    !!resolved &&
    expected.includes(resolved.kind) &&
    // `capability` covers three tables in the prober; only a registered
    // capability carries a renderer page-set.
    (resolved.kind !== "capability" || resolved.subKind === "capability");
  if (!resolved || !sameKind) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `No ${target.kind} '${target.id}' that you can see.`,
    });
  }
  return {
    workspaceId: resolved.workspaceId ?? null,
    subjectKind: bindingSubjectKindFor(target.kind, resolved.kind),
  };
}

/**
 * THE target rule of a `renderer_bindings` write, named by `profileSlug` and
 * `subjectId` as every renderer door receives it. Run by the one write door
 * (`setProfileRenderer`, so the tRPC override, the Hub route, MCP and the
 * approval executor all inherit it), and by each governed door BEFORE its
 * gate, so a person is never handed a binding that cannot serve.
 *
 *   - a per-object target (a playbook, a view, an automation, a run, a
 *     home's `workspace` or `project`: `isPerObjectBindingKind`) is held to
 *     its own slots and scopes, MUST name its object (`subjectId`; without it
 *     the row is a whole-kind binding every such page falls back to), and
 *     that object must be one the caller can open, stored under this very
 *     subject kind (`assertRendererTargetVisible`: a project's id under
 *     `workspace` is refused);
 *   - any other kind is whole-kind only (decision 2026-09-07): a
 *     `subjectId` is refused.
 *
 * The slot, scope and whole-kind refusals throw before any DB round trip.
 */
export async function assertRendererBindingTarget(input: {
  profileSlug: string;
  slot: string;
  scope: string;
  subjectId: string | null | undefined;
  userId: string;
}): Promise<void> {
  const { profileSlug, slot, scope, userId } = input;
  const subjectId = input.subjectId ?? null;
  const kind = perObjectTargetOfSubjectKind(profileSlug);
  if (kind === null) {
    if (subjectId !== null) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "Renderer bindings are whole-kind only — a per-object binding " +
          "(subjectId) is not supported. See renderer-bindings.ts.",
      });
    }
    return;
  }
  // A document's look (`RENDERER_TARGETS.document`, store `attaches`) is the
  // surface attached in its `detail` slot, written by the surface doors only:
  // a binding row here would be written where no reader looks.
  if (RENDERER_TARGETS[kind].store === "attaches") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        `A ${kind}'s look is the surface attached in its detail slot, not a renderer binding: ` +
        `use synap_promote_cell_to_renderer with target {kind:'${kind}', id}, or synap_create_surface ` +
        `(anchor {kind:'${kind}', id}, body 'cell', slot 'detail').`,
    });
  }
  const problem = rendererTargetProblem(kind, slot, scope);
  if (problem) throw new TRPCError({ code: "BAD_REQUEST", message: problem });
  if (subjectId === null) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        `A ${kind} renderer is bound to ONE ${profileSlug}: pass its id as subjectId ` +
        `(or target {kind:'${kind}', id}). Without it the binding would cover every ${profileSlug}.`,
    });
  }
  const visible = await assertRendererTargetVisible(
    { kind, id: subjectId },
    userId
  );
  if (visible.subjectKind !== profileSlug) {
    // A Home is named by the kind its id opens as: a project's Home is
    // never a `workspace` one, or the reverse.
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `No ${profileSlug} '${subjectId}' that you can see.`,
    });
  }
}

/**
 * The `subject_kind` a target's binding is stored under: a profile's slug,
 * a per-object target's own kind, or (a home) the kind its id opens as,
 * resolved through the one prober on the caller's floor. Throws NOT_FOUND
 * for an object the caller cannot see. What a door passes as `profileSlug`
 * to the one write door (`setProfileRenderer`).
 */
export async function bindingSubjectKindOf(
  target: RendererTarget,
  userId: string
): Promise<string> {
  if (target.kind === "profile") return target.slug;
  if (RENDERER_TARGETS[target.kind].storedAs === "target") return target.kind;
  return (await assertRendererTargetVisible(target, userId)).subjectKind;
}

/** What is bound on a target's slot now, or null when nothing is. */
export interface BoundRenderer {
  /** A stored ref; an attached look may also be a document (`scope_home`, `attaches`). */
  ref: RendererRef | { kind: "document"; documentId: string };
  /** Which layer answered (the store's own source vocabulary). */
  source: string;
}

export interface RendererReadQuery {
  target: RendererTarget;
  slot: RendererSlot;
  userId: string;
  /** The lens the reader resolves in, exactly as the desktop passes it. */
  workspaceId: string | null;
  /**
   * The project the reader resolves inside (0487), as `getEffectiveRenderers`
   * takes it: honoured only when the caller can read it.
   */
  projectId?: string | null;
}

/**
 * The ONE reader per store — the same resolution the desktop's read doors run
 * (`profiles.getEffectiveRenderers` for `renderer_bindings`,
 * `capabilities.getEffectiveRenderer` for `capability_pages`, the scope's
 * attached look for `scope_home` and the document's for `attaches`, as that
 * door answers it). Keyed by
 * {@link RendererStore} so a new store cannot exist without a reader:
 * `renderer-targets-have-a-resolver.tripwire.test.ts` writes through each
 * target's door and reads back through this.
 */
export const RENDERER_STORE_READERS: Record<
  RendererStore,
  (q: RendererReadQuery) => Promise<BoundRenderer | null>
> = {
  renderer_bindings: async ({
    target,
    slot,
    userId,
    workspaceId,
    projectId,
  }) => {
    let subjectKind: string;
    try {
      subjectKind = await bindingSubjectKindOf(target, userId);
    } catch (err) {
      // An object the caller cannot see has nothing bound that they may read.
      if (err instanceof TRPCError && err.code === "NOT_FOUND") return null;
      throw err;
    }
    const subjectId = target.kind === "profile" ? null : target.id;
    // The project context, only when the caller can read the project.
    // Loaded only when there is a project to check: the access floor's
    // import graph stays off this path.
    const projectCandidate = bindingProjectFor(
      subjectKind,
      subjectId,
      projectId
    );
    const readableProject = projectCandidate
      ? await (
          await import("../profiles/renderer-binding-authz.js")
        ).readableBindingProject(
          (await import("../../access/context.js")).AccessContext.operator({
            userId,
          }),
          projectCandidate
        )
      : null;
    const hit = await new ProfileResolutionService(
      db
    ).getEffectiveRendererWithSource(
      subjectKind,
      workspaceId,
      SLOT_TO_CONTENT_KIND[slot],
      { userId, subjectId, projectId: readableProject }
    );
    // `default` is the hardcoded system fallback: nothing is bound.
    return hit.source === "default"
      ? null
      : { ref: hit.ref, source: hit.source };
  },
  // A Home: the surface attached in the scope's `detail` slot (lane H3,
  // `services/surfaces/scope-home.ts`), read on the reader's floor.
  scope_home: async ({ target, slot, userId }) => {
    if (target.kind === "profile" || slot !== "detail") return null;
    let of: string;
    try {
      of = await bindingSubjectKindOf(target, userId);
    } catch (err) {
      // A scope the caller cannot see has no Home they may read.
      if (err instanceof TRPCError && err.code === "NOT_FOUND") return null;
      throw err;
    }
    if (of !== "workspace" && of !== "project") return null;
    return readDetailLook({ kind: of, id: target.id }, userId);
  },
  // A document's look: the surface attached in its own `detail` slot (Look
  // picker slice 3), read on the reader's floor. An object the reader cannot
  // see, or no document, has no look they may read.
  attaches: async ({ target, slot, userId }) => {
    if (target.kind !== "document" || slot !== "detail") return null;
    return readDetailLook({ kind: "document", id: target.id }, userId);
  },
  capability_pages: async ({ target, slot, workspaceId }) => {
    if (target.kind === "profile") return null;
    const { pages, source } = await getEffectiveCapabilityRenderer(
      db,
      target.id,
      workspaceId
    );
    const page = pages.find((p) => p.slot === slot);
    return page ? { ref: page.ref, source } : null;
  },
};

/**
 * The surface attached in one anchor's `detail` slot, as a bound renderer:
 * read by `readAnchorLooks` on the reader's floor (an anchor they cannot see
 * answers nothing). Loaded lazily, as the doors load the surfaces service
 * only when an object is named.
 */
async function readDetailLook(
  anchor: { kind: "workspace" | "project" | "document"; id: string },
  userId: string
): Promise<BoundRenderer | null> {
  const [{ readAnchorLooks }, { AccessContext }] = await Promise.all([
    import("../surfaces/attach.js"),
    import("../../access/context.js"),
  ]);
  const look = (
    await readAnchorLooks(AccessContext.operator({ userId }), anchor)
  )?.["entity-detail"];
  if (!look) return null;
  if (look.body === "cell") {
    return look.cellKey
      ? {
          ref: {
            kind: "cell",
            cellKey: look.cellKey,
            props: look.props ?? {},
          },
          source: "attached",
        }
      : null;
  }
  if (!look.surface) return null;
  return {
    ref:
      look.surface.type === "view"
        ? { kind: "view", viewId: look.surface.id }
        : { kind: "document", documentId: look.surface.id },
    source: "attached",
  };
}

/** Read what is bound on a target's slot, through its store's reader. */
export function readBoundRenderer(
  q: RendererReadQuery
): Promise<BoundRenderer | null> {
  return RENDERER_STORE_READERS[RENDERER_TARGETS[q.target.kind].store](q);
}
