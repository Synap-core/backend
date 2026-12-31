import { TRPCError } from "@trpc/server";
import {
  db,
  proposals,
  eq,
  and,
  cellInstances,
  transitionProposal,
} from "@synap/database";
import {
  ProposalStatus,
  CONTENT_KINDS,
  type ContentKind,
} from "@synap/database/schema";
import {
  registerProposalExecutor,
  attachFailureMeta,
  type ProposalExecutorArgs,
} from "../execution-registry.js";
import { reportApproved } from "./shared.js";
import { readCellPlacement } from "../../../services/cells/place-cell-on-view.js";
import {
  declaredFrameIoFields,
  readDeclaredFrameIo,
} from "../../../services/cells/declared-frame-io.js";
import { cellLiveRefusal } from "../../../services/cells/cell-live-authority.js";
import {
  cellDefineScopeRefusal,
  cellInstallRefusal,
  cellRetireRefusal,
  installMarketplaceCell,
  retireCellType,
} from "../../../services/cells/marketplace-cell-lifecycle.js";
import {
  cellContentFingerprint,
  gatedRendererTypeOf,
  proposedCellContent,
  payloadSites,
  stampedCellFingerprint,
  type CellContent,
} from "../../../services/cells/cell-content-fingerprint.js";
import {
  assertPodAdminPerson,
  setCellSites,
} from "../../../services/cells/cell-sites-request.js";

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function isSize(v: unknown): v is { w: number; h: number } {
  return isPlainObject(v) && typeof v.w === "number" && typeof v.h === "number";
}

/**
 * Materialise a gated cell definition through `defineCell` and mark the proposal
 * APPROVED. ONE implementation for both approve keys: `cell/define` (current)
 * and `widget/register` (legacy, back-compat for proposals filed before the
 * Hub widget-definitions door was routed through `defineCell`), which hands its
 * own stored payload here as `innerData`.
 */
export async function applyCellDefineProposal(
  args: ProposalExecutorArgs,
  innerData: Record<string, unknown>
) {
  const { proposal, userId, input } = args;
  const name = innerData.name as string | undefined;
  const rendererSource = innerData.rendererSource as string | undefined;
  if (!name || !rendererSource) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Cell proposal is missing name/rendererSource",
    });
  }

  // Idempotency: defineCell upserts, but skip the whole apply once the row
  // has already been flipped APPROVED (double-click / retried re-approve).
  const [alreadyDone] = await db
    .select({ status: proposals.status })
    .from(proposals)
    .where(eq(proposals.id, input.proposalId));
  if (alreadyDone?.status === ProposalStatus.APPROVED) {
    return { success: true, alreadyApproved: true };
  }

  // APPROVAL PER FINGERPRINT (decision Q9): the content this approval writes
  // must be the content the proposal was filed with. The gate stamps the
  // fingerprint when the proposal is filed and the revise core stamps it again
  // on every revision (`withCellContentFingerprint`), so a payload whose
  // fingerprint is not its stamp was changed by a path that is no door, and
  // nobody reviewed what it now holds. Refused before any write: the proposal
  // stays as it is. No stamp = filed before fingerprints (or a legacy
  // `widget/register` payload): applied as before.
  // Resolved against the row this approval writes, as the stamp was (a kept
  // `builtin` mechanism or egress grant is in both), so a row that changed
  // since the filing is refused too: approving would write content nobody saw.
  const stamp = stampedCellFingerprint(innerData);
  const { defineCell, storedCellContentForPayload } =
    await import("../../../services/cells/define-cell.js");
  const content = stamp
    ? proposedCellContent(
        innerData,
        await storedCellContentForPayload(
          innerData,
          proposal.workspaceId ?? null,
          db
        )
      )
    : null;
  if (stamp && content) {
    const actual = cellContentFingerprint(content);
    if (actual !== stamp) {
      throw new TRPCError({
        code: "CONFLICT",
        message:
          `This cell proposal no longer holds the content it was filed with ` +
          `(fingerprint ${actual.slice(0, 12)}, filed as ${stamp.slice(0, 12)}: ` +
          `the proposal or the stored cell changed since), and nothing was ` +
          `written. Reject it and file the cell again.`,
        cause: { reasonCode: "CELL_CONTENT_FINGERPRINT_MISMATCH" },
      });
    }
  }

  // typeKey the door carried into the gate `data`. Without it an approved
  // cell materialises under `generated:<slug(name)>` — the reviewer
  // approves one key and the pod writes another.
  //
  // Caller-supplied, so it is RE-VALIDATED here rather than trusted: the
  // provenance floor runs again against `proposal.workspaceId`, the scope
  // this proposal was actually REVIEWED at. That matters because `revise`
  // can re-target `proposals.workspaceId` after the payload was written, so
  // a key that was editable at the original scope may be a MINT at the new
  // one.
  const proposedTypeKey =
    typeof innerData.typeKey === "string" && innerData.typeKey.length > 0
      ? innerData.typeKey
      : undefined;
  if (proposedTypeKey) {
    const { assertMayWriteNamespacedTypeKey } =
      await import("../../../services/cells/namespaced-type-key.js");
    await assertMayWriteNamespacedTypeKey(
      proposedTypeKey,
      proposal.workspaceId ?? null
    );
  }

  // A POD-WIDE cell (the reviewed scope has no space) is drawn by every
  // space: only a pod admin approves one into being, as only a pod admin
  // retires one (review M1). Nothing is written on a refusal.
  const podWide = await cellDefineScopeRefusal(
    userId,
    proposal.workspaceId ?? null
  );
  if (podWide) {
    throw attachFailureMeta(
      new TRPCError({
        code: "FORBIDDEN",
        message: `Couldn't apply — ${podWide.error} Nothing was defined.`,
      }),
      { errorClass: "conflict" }
    );
  }

  const frameIo = declaredFrameIoOf(innerData);

  // WHO MAKES A CELL LIVE (founder, 7 Dec 2026, `cell-live-rule.ts`): the
  // approver is an owner or admin of the reviewed space (a pod admin for a
  // pod-wide cell). The review ladder's cell rung refuses anyone else first;
  // this holds the rule for every path that reaches the executor.
  const notLive = await cellLiveRefusal(userId, proposal.workspaceId ?? null);
  if (notLive) {
    throw attachFailureMeta(
      new TRPCError({
        code: "FORBIDDEN",
        message: `Couldn't apply — ${notLive.error}`,
        cause: { reasonCode: notLive.code },
      }),
      { errorClass: "conflict" }
    );
  }

  // A proposal that NAMES a draft version (`cells.versions.sendForReview`)
  // applies THAT draft, the immutable version the reviewer was shown, and the
  // live version it keeps names it (`approved_from`).
  const namedDraft = await approveNamedDraft(
    innerData,
    proposal.workspaceId ?? null,
    proposedTypeKey,
    userId,
    input.proposalId
  );
  if (namedDraft) {
    await markCellProposalApproved(args, input.proposalId);
    return {
      success: true,
      primaryId: namedDraft.cellId,
      primaryKind: "cell" as const,
      primaryRole: "updated" as const,
    };
  }

  // THE WEBSITES IT ASKS FOR: approving allows them, so this yes is held to the
  // rule of every other one. The stamp checked above is the fingerprint of this
  // source with this whole list.
  let externalHosts: string[] | undefined;
  if (payloadSites(innerData).length > 0 && content) {
    assertPodAdminPerson(args.ctx);
    externalHosts = await allowedSitesOf(content, stamp ?? undefined);
  }

  const cell = await defineCell({
    name,
    rendererSource,
    externalHosts,
    typeKey: proposedTypeKey,
    // SCOPE = THE REVIEWED SCOPE, never the payload. This used to read
    // `innerData.workspaceId ?? proposal.workspaceId ?? null`, so the
    // caller-supplied gate `data` chose the cell's scope.
    //
    // PRECISION on the reachable vector (measured, not assumed — the first
    // reading of this bug overstated it): `??` falls through on a payload
    // `null`, so a payload could NOT force POD-GLOBAL. What it COULD do is
    // REDIRECT: a payload naming workspace B out-votes a proposal reviewed
    // under workspace A, and a payload workspace NARROWS a pod-wide
    // proposal into one workspace. Both write the cell at a scope no
    // reviewer approved, which is the defect regardless of direction.
    //
    // The two doors that mint these proposals (MCP `synap_create_cell`,
    // Hub `POST /cells/define`) always write the SAME value into both
    // places, so this is a no-op for every legitimate caller today; the
    // divergence appears the moment the two can differ — e.g. `revise`
    // re-targets `proposals.workspaceId` (that path re-authorizes the
    // DESTINATION, and pod-wide requires pod-admin) while leaving the
    // stored `data.workspaceId` untouched, at which point the stale payload
    // would win over the scope a reviewer actually approved.
    // Matches `view/create` (executors/view.ts), which already reads only
    // `proposal.workspaceId ?? null`.
    workspaceId: proposal.workspaceId ?? null,
    description: (innerData.description as string | null | undefined) ?? null,
    // View-renderer affinity, carried in the gate `data` by the doors that
    // accept it (Hub `POST /cells/define`, MCP `synap_create_cell`).
    // Absent ⇒ undefined ⇒ defineCell leaves any stored affinity untouched.
    viewTypes: Array.isArray(innerData.viewTypes)
      ? (innerData.viewTypes as string[])
      : undefined,
    // Renderer SLOT, carried in the gate `data` by the same two doors.
    // Absent ⇒ undefined ⇒ defineCell leaves an existing row's slot
    // untouched and lets a new row take the column default. Re-validated
    // against the SSOT rather than trusted: the payload is caller-supplied,
    // and an unrecognised value must not reach the column.
    contentKind: (CONTENT_KINDS as readonly string[]).includes(
      innerData.contentKind as string
    )
      ? (innerData.contentKind as ContentKind)
      : undefined,
    // Presentation fields, carried by the Hub widget-definitions door (and
    // the legacy `widget/register` payload). Each is re-validated, never
    // trusted; absent ⇒ undefined ⇒ defineCell derives (mechanism) or leaves
    // the stored value alone.
    // The same reading `proposedCellContent` fingerprints, so the check above
    // and this write cannot disagree on the mechanism.
    rendererType: gatedRendererTypeOf(innerData.rendererType),
    category:
      typeof innerData.category === "string" ? innerData.category : undefined,
    icon: typeof innerData.icon === "string" ? innerData.icon : undefined,
    configSchema: isPlainObject(innerData.configSchema)
      ? innerData.configSchema
      : undefined,
    defaultConfig: isPlainObject(innerData.defaultConfig)
      ? innerData.defaultConfig
      : undefined,
    defaultSize: isSize(innerData.defaultSize)
      ? innerData.defaultSize
      : undefined,
    // Where the reviewed cell lands (`placeOn`, carried in the gate `data` by
    // MCP `synap_create_cell` and Hub `POST /cells/define`). Approving defines
    // the cell AND places its tile, in one transaction, as the APPROVER: a
    // view they may not write, or one that is gone, refuses the whole act and
    // the proposal stays pending. Re-validated, never trusted.
    placeOn: readCellPlacement(innerData.placeOn),
    // What the frame declares it reads / writes, carried by the same two
    // doors. Re-checked against the ceiling, never trusted: a payload that no
    // longer parses is refused and the proposal stays pending. An agent's
    // approved define stays `generated` (no `trustLevel`): its writes propose.
    // READS = WHAT REVIEW SHOWED (side-effects review 7201a122 FX-5, R-C2):
    // review runs a candidate with the reads its payload declares and, when
    // it declares none, reads nothing (`frame-read.ts`, proposal surface).
    // Approving one that declares none therefore stores `[]` (reads nothing),
    // never NULL (undeclared: every ceiling op answered) and never the old
    // declaration of the row it updates. Only this approve path: a person's
    // own define, Synap's built-ins and package installs (`cell/install`,
    // `installRendererBundle`) keep NULL as undeclared.
    ...frameIo,
    reads: frameIo.reads ?? [],
    // The version this approval keeps names it (`widget_definition_versions`).
    proposalId: input.proposalId,
    userId,
  });

  await markCellProposalApproved(args, input.proposalId);
  return {
    success: true,
    primaryId: cell.id,
    // Also for a legacy `widget/register` row, whose target type is no kind.
    primaryKind: "cell" as const,
    primaryRole: cell.changeType,
  };
}

/** The sites of an approved definition, through the one rule, or refused. */
async function allowedSitesOf(
  content: CellContent,
  approvedContentSha256: string | undefined
): Promise<string[] | undefined> {
  const { resolveCellSites } =
    await import("../../../services/cells/cell-sites.js");
  const sites = [...(content.externalHosts ?? [])];
  return asCellSitesRefusal(async () =>
    resolveCellSites({
      sites,
      approvedContentSha256,
      stored: [],
      source: content.rendererSource,
      rendererType: content.rendererType,
      deps: undefined,
      reads: content.reads,
      isPerson: true,
    })
  );
}

/** Run a site decision; its refusal keeps the proposal open, in plain words. */
async function asCellSitesRefusal<T>(run: () => Promise<T>): Promise<T> {
  const { CellSitesError } =
    await import("../../../services/cells/cell-sites.js");
  try {
    return await run();
  } catch (err) {
    if (!(err instanceof CellSitesError)) throw err;
    throw attachFailureMeta(
      new TRPCError({
        code: "CONFLICT",
        message:
          err.reasonCode === "CELL_SITES_NEED_A_YES"
            ? "This cell, or the websites it needs, changed since this was asked. Nothing was allowed: ask the agent to file it again."
            : err.message,
        cause: { reasonCode: err.reasonCode },
      }),
      { errorClass: "conflict" }
    );
  }
}

/** Mark an applied `cell/define` proposal approved and say so. */
async function markCellProposalApproved(
  { proposal, userId, deps }: ProposalExecutorArgs,
  proposalId: string
): Promise<void> {
  await transitionProposal(db, {
    to: ProposalStatus.APPROVED,
    set: {
      reviewedBy: userId,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    },
    where: eq(proposals.id, proposalId),
  });

  // Report to IS telemetry (fire-and-forget — never blocks)
  reportApproved(deps, proposal, proposalId);

  deps.emitProposalReviewed(
    proposalId,
    proposal.workspaceId,
    "approved",
    userId
  );
}

/**
 * Apply the draft a `cell/define` payload names, or null when it names none.
 * Refused, with nothing written, when the draft is not the reviewed cell's
 * (another scope or key), or when the payload no longer says what the draft
 * holds (a `revise` of the proposal changed it: nobody reviewed the draft it
 * would now apply).
 */
async function approveNamedDraft(
  innerData: Record<string, unknown>,
  reviewedWorkspaceId: string | null,
  proposedTypeKey: string | undefined,
  userId: string,
  proposalId: string
): Promise<{ cellId: string } | null> {
  const {
    approveCellDraft,
    cellDefinePayloadMatchesDraft,
    draftNamedBy,
    CellVersionError,
  } = await import("../../../services/cells/cell-version-lifecycle.js");
  let named: ReturnType<typeof draftNamedBy>;
  try {
    named = draftNamedBy(innerData);
  } catch (err) {
    if (err instanceof CellVersionError) {
      throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
    }
    throw err;
  }
  if (!named) return null;
  const refuse = (message: string) =>
    attachFailureMeta(new TRPCError({ code: "CONFLICT", message }), {
      errorClass: "conflict",
    });
  const { widgetDefinitions, widgetDefinitionVersions } =
    await import("@synap/database/schema");
  const [cell] = await db
    .select({
      id: widgetDefinitions.id,
      typeKey: widgetDefinitions.typeKey,
      workspaceId: widgetDefinitions.workspaceId,
    })
    .from(widgetDefinitions)
    .where(eq(widgetDefinitions.id, named.cellId))
    .limit(1);
  if (
    !cell ||
    (cell.workspaceId ?? null) !== reviewedWorkspaceId ||
    (proposedTypeKey !== undefined && cell.typeKey !== proposedTypeKey)
  ) {
    throw refuse(
      "This cell proposal names a version of a cell that is not the one it was reviewed for, and nothing was written."
    );
  }
  const [draft] = await db
    .select({
      definition: widgetDefinitionVersions.definition,
      draft: widgetDefinitionVersions.draft,
    })
    .from(widgetDefinitionVersions)
    .where(
      and(
        eq(widgetDefinitionVersions.widgetDefinitionId, cell.id),
        eq(widgetDefinitionVersions.version, named.version)
      )
    )
    .limit(1);
  if (!draft?.draft) {
    throw refuse(
      `This cell proposal names version ${named.version}, which is not a draft of this cell, and nothing was written.`
    );
  }
  if (
    !cellDefinePayloadMatchesDraft(
      innerData,
      cell,
      named.version,
      draft.definition as never
    )
  ) {
    throw refuse(
      `This cell proposal no longer says what draft ${named.version} holds (it was revised since it was sent), and nothing was written. Reject it and send the draft for review again.`
    );
  }
  try {
    return await approveCellDraft({
      cellId: cell.id,
      version: named.version,
      userId,
      proposalId,
    });
  } catch (err) {
    if (err instanceof CellVersionError) {
      throw attachFailureMeta(
        new TRPCError({
          code: err.code,
          message: `Couldn't apply — ${err.message}`,
        }),
        { errorClass: "conflict" }
      );
    }
    throw err;
  }
}

/** The declared reads / writes a `cell/define` payload carries, re-checked. */
function declaredFrameIoOf(
  innerData: Record<string, unknown>
): ReturnType<typeof declaredFrameIoFields> {
  const io = readDeclaredFrameIo({
    reads: innerData.reads,
    writes: innerData.writes,
  });
  if (!io.ok) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `This cell proposal declares reads or writes outside what a frame may ask (${io.error}), and nothing was written.`,
    });
  }
  return declaredFrameIoFields(io);
}

/** Register the cell/define approve executor. */
export function registerCellExecutors(): void {
  // ── cell / define ────────────────────────────────────────────────────────────
  // A gated `synap_create_cell` (agent-authored AI-generated renderer source —
  // the MCP adapter threads agentUserId into the gate) lands here on approval.
  // Materializes via the SAME `defineCell` door the operator auto-apply path uses,
  // so the widget_definitions upsert + realtime refresh event match exactly.
  // Without this executor the `*/*` catch-all would flip the proposal APPROVED and
  // emit a `cell.define.validated` event that NO worker handles (the materializer
  // `cell` case is `cell.create`/cell-instances only) — the definition would never
  // be written. The distinct action (`cell.define`) keeps it off that path.
  registerProposalExecutor({
    key: "cell/define",
    async execute(ctx) {
      const innerData = ((ctx.proposal.data as Record<string, unknown>)?.data ??
        {}) as Record<string, unknown>;
      return applyCellDefineProposal(ctx, innerData);
    },
  });

  // ── cell / update ─────────────────────────────────────────────────────────
  // Before the payload widening this gate stored `{ id }` alone — and the whole
  // point of this door is the new `config`, so an approved proposal had nothing
  // to write. It now carries `{ id, config, workspaceId }`.
  //
  // NO PROCEDURE TO REPLAY: unlike `tool/update` or `role/update`, the direct
  // path here is an inline `db.update(cellInstances)` inside the REST handler
  // (`hub-protocol/rest/cell-instances.ts` PATCH), not a tRPC mutation. There is
  // no router door to re-enter, so this MIRRORS that `.set()` exactly — the same
  // shape `tool/create` uses for its inline insert. If that handler ever grows a
  // side effect, it must be added here too; there is no shared door to inherit
  // it from.
  //
  // WORKSPACE: taken from the STORED payload, which the gate recorded as the
  // CONFINED value (never the raw request `body.workspaceId`). The `.where()`
  // below re-applies it as a scope predicate exactly as the direct path does, so
  // an approval can never write a cell outside the workspace that was reviewed.
  registerProposalExecutor({
    key: "cell/update",
    async execute({ proposal, userId, input, deps }) {
      const raw = (proposal.data ?? {}) as Record<string, unknown>;
      const inner = (raw.data ?? raw ?? {}) as Record<string, unknown>;
      const cellId =
        (inner.id as string | undefined) ??
        (raw.id as string | undefined) ??
        proposal.targetId;
      if (!cellId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Cell update proposal is missing the cell id",
        });
      }
      const config = inner.config as Record<string, unknown> | undefined;
      if (config === undefined) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Cell update proposal carries no `config` — nothing to apply.",
        });
      }

      const wsLens =
        (inner.workspaceId as string | undefined) ??
        proposal.workspaceId ??
        undefined;
      if (!wsLens) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Cell update proposal has no workspace scope — refusing an unscoped write.",
        });
      }

      // Idempotency: approve is not status-guarded before dispatch. The update
      // itself is idempotent, but the guard keeps the emit/report half from
      // firing twice.
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      const [row] = await db
        .update(cellInstances)
        .set({ config, updatedAt: new Date() })
        .where(
          and(
            eq(cellInstances.id, cellId),
            eq(cellInstances.workspaceId, wsLens)
          )
        )
        .returning();
      if (!row) {
        // Matches the direct path's own not-found branch. Throwing leaves the
        // proposal PENDING rather than reporting a write that never landed.
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Cell to update no longer exists in the proposed workspace",
        });
      }

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: eq(proposals.id, input.proposalId),
      });

      reportApproved(deps, proposal, input.proposalId);

      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true };
    },
  });

  // ── cell / install ─────────────────────────────────────────────────────────
  // An agent asked to install a marketplace cell (`POST /cells/install`).
  // Approving installs it as the approver, who must be able to write in the
  // space the proposal was REVIEWED at (never the payload's), through the same
  // `installMarketplaceCell` the person's own call runs.
  registerProposalExecutor({
    key: "cell/install",
    async execute({ proposal, payload, userId, input, deps }) {
      if (await alreadyApproved(input.proposalId)) {
        return { success: true, alreadyApproved: true };
      }
      const inner = innerDataOf(proposal.data);
      const workspaceId = proposal.workspaceId;
      const packageSlug = inner.packageSlug;
      const cellKey = inner.cellKey;
      if (
        !workspaceId ||
        typeof packageSlug !== "string" ||
        typeof cellKey !== "string"
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Cell install proposal is missing its space, package or cell key.",
        });
      }
      const result =
        (await cellInstallRefusal(userId, workspaceId)) ??
        (await installMarketplaceCell({
          packageSlug,
          cellKey,
          workspaceId,
          userId,
        }));
      if (!result.ok) {
        throw attachFailureMeta(
          new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `Couldn't apply — ${result.error}. Nothing was installed.`,
          }),
          { errorClass: "conflict" }
        );
      }
      await markApproved(input.proposalId, payload, userId, {
        typeKey: result.typeKey,
      });
      reportApproved(deps, proposal, input.proposalId);
      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true };
    },
  });

  // ── cell / allow_sites ─────────────────────────────────────────────────────
  // An agent's cell needs websites (`requestCellSites`). The yes is a person's,
  // in pod admin, for exactly the code and the list the request names: the
  // stored cell is read again and written by `setCellSites`, the same rule as
  // a person's own save.
  registerProposalExecutor({
    key: "cell/allow_sites",
    async execute({ proposal, payload, userId, input, deps, ctx }) {
      if (await alreadyApproved(input.proposalId)) {
        return { success: true, alreadyApproved: true };
      }
      assertPodAdminPerson(ctx);
      const inner = innerDataOf(proposal.data);
      const sites = payloadSites(inner);
      if (typeof inner.id !== "string" || sites.length === 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This request names no cell or no website.",
        });
      }
      const cellId = inner.id;
      const cell = await asCellSitesRefusal(() =>
        setCellSites({
          at: { id: cellId },
          sites,
          approvedContentSha256: stampedCellFingerprint(inner) ?? undefined,
          userId,
          proposalId: input.proposalId,
        })
      );
      await markApproved(input.proposalId, payload, userId, { sites });
      reportApproved(deps, proposal, input.proposalId);
      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return {
        success: true,
        primaryId: cell.id,
        primaryKind: "cell" as const,
        primaryRole: "updated" as const,
      };
    },
  });

  // ── cell / retire ──────────────────────────────────────────────────────────
  // An agent asked to retire a cell type (`DELETE /cells/:typeKey`). Approving
  // retires it as the approver, checked with the door's own floor: a pod admin
  // for a pod-wide cell, a person who can write in the space otherwise. A cell
  // already retired is a conflict, never a silent success.
  registerProposalExecutor({
    key: "cell/retire",
    async execute({ proposal, payload, userId, input, deps }) {
      if (await alreadyApproved(input.proposalId)) {
        return { success: true, alreadyApproved: true };
      }
      const inner = innerDataOf(proposal.data);
      const typeKey = inner.typeKey;
      if (typeof typeKey !== "string" || typeKey.length === 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Cell retire proposal is missing the cell's type key.",
        });
      }
      // The scope this proposal was REVIEWED at, never the payload's.
      const workspaceId = proposal.workspaceId ?? null;
      const refused = await cellRetireRefusal(userId, workspaceId);
      if (refused) {
        throw attachFailureMeta(
          new TRPCError({
            code: "FORBIDDEN",
            message: `Couldn't apply — ${refused.error} Nothing was retired.`,
          }),
          { errorClass: "conflict" }
        );
      }
      if (!(await retireCellType(typeKey, workspaceId))) {
        throw attachFailureMeta(
          new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "Couldn't apply — this cell is already retired or gone. Nothing was retired.",
          }),
          { errorClass: "conflict" }
        );
      }
      await markApproved(input.proposalId, payload, userId, {
        retiredAt: new Date().toISOString(),
      });
      reportApproved(deps, proposal, input.proposalId);
      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true };
    },
  });
}

/** The gate's stored `data` (the door's own payload sits under `data`). */
function innerDataOf(data: unknown): Record<string, unknown> {
  const raw = (isPlainObject(data) ? data : {}) as Record<string, unknown>;
  return isPlainObject(raw.data) ? raw.data : raw;
}

async function alreadyApproved(proposalId: string): Promise<boolean> {
  const [current] = await db
    .select({ status: proposals.status })
    .from(proposals)
    .where(eq(proposals.id, proposalId));
  return current?.status === ProposalStatus.APPROVED;
}

/** Flip the proposal to approved, recording what was applied. */
async function markApproved(
  proposalId: string,
  payload: ProposalExecutorArgs["payload"],
  userId: string,
  applied: Record<string, unknown>
): Promise<void> {
  await transitionProposal(db, {
    to: ProposalStatus.APPROVED,
    set: {
      data: { ...payload, applied } as unknown as typeof payload,
      reviewedBy: userId,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    },
    where: eq(proposals.id, proposalId),
  });
}
