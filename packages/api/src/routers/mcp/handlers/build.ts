/**
 * MCP tool handlers — build domain.
 *
 * Split out of `adapter.ts`'s single switch (router-decomposition Wave 7).
 * Each export is a `Partial<Record<toolName, handler>>` merged into the
 * combined dispatch map in `adapter.ts`. Behavior is byte-identical to the
 * original `case` blocks — only the wrapping (switch case → object entry,
 * captured locals → `ctx` fields) changed.
 */

import {
  START_RULE,
  STARTABLES_UNREAD,
} from "../../../services/playbooks/start-rule.js";
import { withProposalTargetPlace } from "../../../access/proposal-target-place.js";
import { hiddenViewsNote } from "../../../services/extensions/hidden.js";
import { ASK_SKILL_HINT } from "../tools/ask-wire-schema.js";
import { TRPCError } from "@trpc/server";
import { AskSchema } from "@synap-core/types/ask";
import type { SlotAsk } from "@synap/playbooks";
import type { AskResolvesWhen as ResolvesWhenArg } from "@synap-core/types/ask";
import { fullUuidError, toolError } from "../tool-errors.js";
import { playbooksRouter } from "../../playbooks.js";
import { createHubProtocolCallerContext } from "../../hub-protocol/utils.js";
import {
  PLAYBOOKS_DIGEST_NOTE,
  toPlaybookDigest,
  toViewDigest,
  VIEWS_DIGEST_NOTE,
} from "./read-lean.js";
import {
  isUuid,
  logger,
  resolveProposalId,
} from "../../hub-protocol/rest/_shared.js";
import { revisionReplyFields } from "../../hub-protocol/rest/_codecs/proposal.js";
import { proposals } from "@synap/database/schema";
import {
  agentMayPlace,
  checkCellPlacement,
  requestCellPlacement,
} from "../../../services/cells/place-cell-on-view.js";
import type { RendererRef } from "@synap/database";
import {
  RENDERER_TARGETS,
  readRendererTarget,
  rendererTargetProblem,
} from "../../../services/renderers/renderer-targets.js";
import {
  assertCellBindable,
  assertRendererTargetVisible,
  bindingSubjectKindOf,
  cellRendererRefFor,
  readBoundRenderer,
} from "../../../services/renderers/renderer-target-checks.js";
import {
  bindCapabilityRenderer,
  withCapabilityPage,
} from "../../../services/capabilities/bind-capability-renderer.js";
import { getDb, getRequestGrant, eq } from "@synap/database";
import {
  processReadableByGrant,
  runsDigestReadableByGrant,
} from "../../../access/grant-door-fence.js";
import { readRunsDigest } from "../../../services/playbooks/runs-digest.js";
import { AccessContext, scopedDb } from "../../../access/index.js";
import { assertKeyMayWrite } from "../../../utils/assert-key-may-write.js";
import { sessionReviewUrlField } from "../../../utils/pod-admin-origin.js";
import { skillsRouter as regularSkillsRouter } from "../../skills.js";
import { skillAuthoringProblem } from "../../../services/skills/skill-authoring.js";
import {
  REQUIRED_TOOLS_SHAPE_MESSAGE,
  readRequiredToolNames,
  resolveRequiredToolNames,
} from "../../../services/skills/required-tool-names.js";
import { sameNameSkill } from "../../../services/skills/same-name-skill.js";
import {
  updateSkillGoverned,
  type SkillUpdatePatch,
} from "../../../services/skills/update-skill-governed.js";
import {
  ok,
  withNextSurface,
  NEXT_SURFACE,
  type NextSurface,
  requireScope,
  readReasoning,
  rejectMissingWriteWorkspace,
  resolveEntityWorkspaceId,
  type McpToolContext,
  type CallToolResult,
  type McpHandlerMap,
  pageSlice,
  LIST_PAGE_MAX,
  VIEWS_PAGE_DEFAULT,
  WIDGETS_PAGE_DEFAULT,
  PLAYBOOKS_PAGE_DEFAULT,
  PLAYBOOK_STAGES_PAGE_DEFAULT,
  PLAYBOOK_STAGES_PAGE_MAX,
} from "./shared.js";
import { withSimilarWarning } from "../../../services/document-siblings/find-siblings.js";
import {
  readWhyNew,
  reasonWithWhyNew,
  siblingGate,
  surfaceDocument,
} from "./document-siblings.js";
import type { ToolArgs } from "../define-tool.js";
import type { PlaybookStageInput } from "../../../schemas/playbook-stage.js";
import {
  applyStageEdits,
  stagesRevision,
} from "../../../services/playbooks/stage-edits.js";
import { compactPlaybookMatches } from "./match-playbooks-compact.js";
import { fitCursorPage } from "./fit-reply.js";
import { encodeDefinitionCursor } from "../../../utils/keyset-cursor.js";
import type { SurfaceSpec } from "@synap-core/types/surfaces";
import type { ProposalRevisionPatch } from "../../../services/proposals/proposals-service.js";
import type {
  AttachOutcome,
  DetachOutcome,
} from "../../../services/surfaces/attach.js";
import type { CreateOutcome } from "../../../services/surfaces/create.js";
import {
  createPlaybookDoor,
  getPlaybookDoor,
  getProcessDoor,
  listPlaybooksDoor,
  runPlaybookDoor,
  updatePlaybookDoor,
  type PlaybookDoorIdentity,
  type PlaybookDoorOutcome,
} from "../../hub-protocol/playbook-doors.js";
import {
  compactScorecard,
  computePlaybookScorecards,
} from "@synap/jobs/utils/playbook-scorecard.js";

/**
 * A surface write's answer: a refusal or a denial is a tool error (nothing was
 * filed or written); `proposed` and every applied outcome go back as they are,
 * with their `/open/<kind>/<id>?surface=<id>` link (`ok()`).
 */
function surfaceAnswer(
  toolName: string,
  outcome: CreateOutcome | AttachOutcome | DetachOutcome
): CallToolResult {
  return refusalOf(toolName, outcome) ?? ok(outcome);
}

/** The tool error for a refusal or a denial; null for any other outcome. */
function refusalOf(
  toolName: string,
  outcome: CreateOutcome | AttachOutcome | DetachOutcome
): CallToolResult | null {
  if (outcome.status === "refused") {
    return toolError(`Tool '${toolName}': ${outcome.error}`);
  }
  if (outcome.status === "denied") {
    return toolError(`Tool '${toolName}': ${outcome.reason}`);
  }
  return null;
}

/**
 * `synap_promote_cell_to_renderer` for ONE playbook, or for the Home of ONE
 * space or project (lane H3: the one Home store is the scope's `detail`
 * slot), aliased onto the surface door: binding makes the cell the object's
 * look in `slot` (a new cell instance, attached, replacing the slot's earlier
 * look); `clear` takes the slot's looks off. Same governance as the surface
 * door: an agent's call is a proposal.
 */
async function promoteOntoAttachment(
  ctx: McpToolContext,
  input: {
    anchor: {
      kind:
        "playbook" | "workspace" | "project" | "document" | "track" | "session";
      id: string;
    };
    target: { kind: string; id: string };
    slot: string;
    cellKey: string | null;
    props?: Record<string, unknown>;
    workspaceId: string | null;
    reasoning?: string;
  }
): Promise<CallToolResult> {
  const { toolName, userId, agentUserId, sessionId } = ctx;
  const actor = {
    userId,
    agentUserId: agentUserId ?? null,
    sessionId: sessionId ?? null,
    ...(input.reasoning ? { reasoning: input.reasoning } : {}),
    door: toolName,
  };
  const { anchor, target } = input;
  const { surfaceKeyRefusal } =
    await import("../../../services/surfaces/key-binding.js");
  if (input.cellKey) {
    // A key bound to one space makes surfaces in that space only (H3).
    const offKey = await surfaceKeyRefusal({
      keyWorkspaceId: ctx.keyWorkspaceId,
      userId,
      anchor,
      bodyWorkspaceId: input.workspaceId,
    });
    if (offKey) return surfaceAnswer(toolName, offKey);
    const { createSurface } =
      await import("../../../services/surfaces/create.js");
    const outcome = await createSurface(
      actor,
      {
        anchor,
        body: "cell",
        title: input.cellKey,
        spec: {
          cellKey: input.cellKey,
          ...(input.props ? { props: input.props } : {}),
          ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
        },
        slot: input.slot,
      },
      { replaceSlot: true }
    );
    return (
      refusalOf(toolName, outcome) ??
      ok({ ...outcome, target, slot: input.slot, via: "attached" })
    );
  }
  // Clear: every look the playbook carries in that slot comes off.
  const { attachmentsInSlot, detachSurface, hiddenHomeClearRefusal } =
    await import("../../../services/surfaces/attach.js");
  const hidden = await hiddenHomeClearRefusal(anchor, input.slot, userId);
  if (hidden) return surfaceAnswer(toolName, hidden);
  const inSlot = await attachmentsInSlot(anchor, input.slot);
  const outcomes = [];
  for (const row of inSlot) {
    const offKey = await surfaceKeyRefusal({
      keyWorkspaceId: ctx.keyWorkspaceId,
      userId,
      anchor,
      surface: row,
    });
    if (offKey) return surfaceAnswer(toolName, offKey);
    const outcome = await detachSurface(actor, { anchor, surface: row });
    const refused = refusalOf(toolName, outcome);
    if (refused) return refused;
    outcomes.push(outcome);
  }
  return ok({
    status:
      outcomes.length === 0
        ? "absent"
        : outcomes.some((o) => o.status === "proposed")
          ? "proposed"
          : "detached",
    outcomes,
    target,
    slot: input.slot,
    via: "attached",
  });
}

function playbookDoorIdentity(ctx: McpToolContext): PlaybookDoorIdentity {
  return {
    userId: ctx.userId,
    scopes: ctx.apiKeyScopes,
    agentUserId: ctx.agentUserId,
    sessionId: ctx.sessionId,
    keyType: ctx.keyType,
    keyWorkspaceId: ctx.keyWorkspaceId,
  };
}

/**
 * This door's rendering of a shared playbook-door outcome. `next` is the
 * surface to propose on a result (`nextSurface`, synap_create_playbook only).
 */
async function renderPlaybookDoorOutcome<T>(
  outcome: PlaybookDoorOutcome<T>,
  userId: string,
  next?: NextSurface
): Promise<CallToolResult> {
  switch (outcome.kind) {
    case "result":
      return ok(next ? withNextSurface(outcome.result, next) : outcome.result);
    case "missing_workspace":
      return rejectMissingWriteWorkspace(userId);
    case "invalid":
      return ok({
        error: outcome.error,
        ...(outcome.candidates ? { candidates: outcome.candidates } : {}),
      });
    case "not_found":
      return ok({ error: outcome.error });
  }
}

/**
 * What a launch (`synap_start_session` with `launch: true`) takes, and what
 * only a launch takes: the start_session inputs marked `launchInput`
 * (tools/index.ts) plus the inputs every write derives (`sessionId`). Read
 * off the zod input once: no second list of names to drift from it.
 */
let launchInputList: { taken: string[]; only: string[] } | undefined;
export async function launchInputs(): Promise<{
  taken: string[];
  only: string[];
}> {
  if (launchInputList) return launchInputList;
  const [{ toolDefinition, declaredArgNames }, { launchRole }] =
    await Promise.all([
      import("../define-tool.js"),
      import("../tool-input.js"),
    ]);
  const shape: Record<string, object> = toolDefinition("synap_start_session")!
    .input.shape;
  const marked = Object.keys(shape).filter((k) => launchRole(shape[k]!));
  const derived = declaredArgNames("synap_start_session")!.filter(
    (k) => !(k in shape)
  );
  launchInputList = {
    taken: [...marked, ...derived],
    only: marked.filter((k) => launchRole(shape[k]!) === "launch-only"),
  };
  return launchInputList;
}

/**
 * `synap_start_session` with `launch: true` (old name `synap_run_playbook`):
 * RUN the playbook through the shared run door (`runPlaybookDoor`, the one
 * Hub REST `POST /playbooks/:id/run` calls): name resolution, the write-home
 * ladder, the governed `playbooks.run` and its run choice
 * (`resolveRunChoice`) live there once. It takes only the playbook inputs:
 * the run's goal, criteria and outputs are the playbook's (an agent's launch
 * is the person's draft), so a start's NO_CRITERIA rule does not apply.
 */
export async function launchPlaybook(
  ctx: McpToolContext<ToolArgs<"synap_start_session">>
): Promise<CallToolResult> {
  const { toolName, args, userId, requestedWorkspaceId } = ctx;
  const { taken } = await launchInputs();
  const notTaken = Object.entries(args)
    .filter(([k, v]) => v !== undefined && !taken.includes(k))
    .map(([k]) => k);
  if (notTaken.length > 0) {
    return toolError(
      `${toolName} with launch: true does not take ${notTaken.map((k) => `\`${k}\``).join(", ")} — NOTHING WAS CHANGED. A run's goal and criteria are its playbook's; it takes only ${taken.join(", ")}.`
    );
  }
  // The schema takes "": a blank string reads as not given.
  const trimmed = (v: string | null | undefined) => v?.trim() || undefined;
  const parentSessionId = trimmed(args.parentSessionId);
  const suspendedIntent = trimmed(args.suspendedIntent);
  if (suspendedIntent && !parentSessionId) {
    return toolError(
      "suspendedIntent needs parentSessionId: it is the line the parent waits on."
    );
  }
  const outcome = await runPlaybookDoor(playbookDoorIdentity(ctx), {
    workspaceId: requestedWorkspaceId,
    playbookId: trimmed(args.templateId),
    playbookName: trimmed(args.playbookName),
    subjectId: trimmed(args.subjectEntityId),
    params: args.params,
    agentIds: args.agentIds,
    reasoning: args.reasoning,
    projectId: trimmed(args.projectId),
    trackId: trimmed(args.trackId),
    trackStage: trimmed(args.trackStage),
    goalCriterionKeys: args.goalCriterionKeys,
    handToAgentId: trimmed(args.handToAgentId),
    // Checked by `playbooks.run` (`hand-role.ts`), never dropped.
    role: trimmed(args.role),
    // Validated by `playbooks.run` (`playbookRunnerSchema`), never dropped.
    ...(args.runner !== undefined ? { runner: args.runner } : {}),
    ...(args.stageRunners !== undefined
      ? { stageRunners: args.stageRunners }
      : {}),
    parentSessionId,
    suspendedIntent,
    ...(args.startAnother === true ? { startAnother: true } : {}),
    // Held as the person's draft even when the run would start at once.
    ...(args.draft === true ? { draft: true } : {}),
    source: "mcp",
  });
  return renderPlaybookDoorOutcome(outcome, userId);
}

/**
 * What match_playbooks actually searched when it auto-picked a workspace —
 * said for the case that actually happened.
 *
 * The note used to claim playbooks "were matched against ONE workspace" while
 * the result held playbooks from several: `playbooks.matchForEntity` reads the
 * catalog through the playbooks VisibilityRule with NO workspace lens
 * (`AccessContext.from(ctx)`), i.e. every active playbook in ANY workspace the
 * caller can see plus pod-wide ones. The picked workspace does NOT filter the
 * matches; it is only the lens `loadFacetSlugsBatch` reads an entity's ROLE
 * facets through (which roles widen the kind match). So the note says what
 * was searched, what the pick did, and that each row carries its own
 * `workspaceId`.
 *
 * `resolveEntityWorkspaceId` auto-picks both when NO entity was given and when
 * a given entity's workspace could not be resolved; the two cases get
 * different words. A projectId ranks track templates higher but never chooses
 * the workspace — say so, or the caller reads the project as the scope.
 */
export function matchScopeNote(p: {
  entityGiven: boolean;
  matchWsId: string;
  memberCount: number;
  projectId?: string;
}): string {
  const searched = `Playbooks were matched across all your ${p.memberCount} member workspaces plus pod-wide ones — each result carries its own workspaceId; check it before running one.`;
  const why = p.entityGiven
    ? `The entity's own workspace could not be resolved (deleted, pod-global, or not visible to you), so its role facets were read through an auto-picked workspace (${p.matchWsId}): roles it holds only in another space did not widen the match. ${searched} Pass workspaceId to read the entity's roles in the right space.`
    : `No workspaceId or entityId was given. ${searched} The auto-picked workspace (${p.matchWsId}) is only the call's context; it does not filter the matches. Pass entityId to also match that entity's kind and roles.`;
  const project = p.projectId
    ? ` projectId ${p.projectId} only lifts that project's track templates in the ranking; it does not choose the workspace.`
    : "";
  return why + project;
}

/**
 * What else can be started, beside the ranked rows: every goal template and
 * playbook the caller may use, by name and what it is for. `undefined` when
 * there is nothing more to offer.
 */
async function alsoStartable(p: {
  userId: string;
  agentUserId?: string | null;
  /** The ranked rows the reply already carries. */
  ranked: ReadonlyArray<{ id: string }>;
  /** The record asked about: what does not fit its state is not listed. */
  entityId?: string;
}) {
  const { readStartables, startableLine, startableRow } =
    await import("../../../services/playbooks/startable.js");
  let found: Awaited<ReturnType<typeof readStartables>>;
  try {
    found = await readStartables(p);
  } catch (err) {
    // The ranked rows still stand; "nothing else" would be a guess.
    logger.warn({ err }, "match_playbooks: startable list NOT read");
    return STARTABLES_UNREAD;
  }
  if (!found) return undefined;
  const rest = (rows: typeof found.goals) =>
    rows.filter((r) => !p.ranked.some((m) => m.id === r.id));
  const goals = rest(found.goals);
  const unfit = p.entityId
    ? await (
        await import("../../../services/playbooks/record-state.js")
      ).unfitForRecord({
        userId: p.userId,
        entityId: p.entityId,
        offered: found.work,
      })
    : new Set<string>();
  const work = rest(found.work).filter((w) => !unfit.has(w.id));
  if (goals.length + work.length === 0) return undefined;
  const listedGoals = goals.slice(0, ALSO_GOALS_LISTED).map((g) => ({
    ...startableRow(g),
    ...paramsOf(g.params),
  }));
  // One line a playbook, "id name: what it is for": there can be a hundred,
  // and the reply is capped whole. What the rest of the reply leaves is their
  // budget: the "for" shortens first, so every NAME is still offered; then
  // the last names go, counted.
  const size = (v: unknown) => JSON.stringify(v).length;
  const budget = ALSO_REPLY_BUDGET - size(p.ranked) - size(listedGoals);
  const lines = (cap: number) =>
    work.map((w) => {
      const line = cap > 0 ? startableLine(w.description, cap) : undefined;
      return `${w.id} ${w.name}${line ? `: ${line}` : ""}`;
    });
  const listed =
    ALSO_WORK_LINE_CAPS.map(lines).find((rows) => size(rows) <= budget) ??
    lines(0);
  while (listed.length > 0 && size(listed) > budget) listed.pop();
  return {
    howTo: `\`playbooks\` share a word with the request; these may fit it better. Choose by meaning, in any language. ${START_RULE} \`work\`: synap_start_session with templateId (the id before its name), and subjectEntityId when it is about one record. A goal: synap_start_track with playbookId and params (newProject when its project does not exist). None fits: say so, and make your own.`,
    goals: listedGoals,
    work: listed,
    ...(goals.length > ALSO_GOALS_LISTED
      ? { moreGoals: goals.length - ALSO_GOALS_LISTED }
      : {}),
    ...(work.length > listed.length
      ? { moreWork: work.length - listed.length }
      : {}),
  };
}

/** The "what it is for" of a listed playbook, in characters: the longest that fits. */
const ALSO_WORK_LINE_CAPS = [60, 40, 25];
/** The whole reply but its notes; `REPLY_CAP_CHARS` caps it at 16,000. */
const ALSO_REPLY_BUDGET = 14_000;
const ALSO_GOALS_LISTED = 24;

/** A goal template's questions, by name: what `params` answers. */
function paramsOf(params: unknown): { params?: Record<string, string> } {
  if (!Array.isArray(params) || params.length === 0) return {};
  return {
    params: Object.fromEntries(
      (params as Array<{ name?: string; label?: string }>)
        .filter((q) => q.name)
        .map((q) => [q.name!, q.label ?? q.name!])
    ),
  };
}

export const buildHandlers = {
  synap_create_cell: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // A declaration outside the ceiling is refused before anything is filed.
    const { readDeclaredFrameIo, declaredFrameIoFields } =
      await import("../../../services/cells/declared-frame-io.js");
    const declared = readDeclaredFrameIo(args);
    if (!declared.ok) {
      throw new Error(`Invalid synap_create_cell args: ${declared.error}`);
    }
    const declaredFields = declaredFrameIoFields(declared);
    // A key bound to one space defines in that space only, never pod-wide
    // (review H3); a pod-wide cell needs a pod admin (review M1).
    const { confineCellScope } =
      await import("../../hub-protocol/confine-workspace.js");
    const scope = confineCellScope(ctx.keyWorkspaceId, args.workspaceId);
    if (!scope.ok) throw new Error(scope.error);
    const cellWorkspaceId = scope.workspaceId;
    const { cellDefineScopeRefusal } =
      await import("../../../services/cells/marketplace-cell-lifecycle.js");
    const podWide = await cellDefineScopeRefusal(userId, cellWorkspaceId);
    if (podWide) throw new Error(podWide.error);
    // Define-time check BEFORE the gate: a source that cannot mount in the
    // frame is refused now, with its line and its fix, instead of becoming a
    // proposal a person approves and then watches fail on every open.
    const { assertCellSourceMounts, resolveCellTypeKey } =
      await import("../../../services/cells/define-cell.js");
    const { readAskedSites } =
      await import("../../../services/cells/cell-sites.js");
    const sites = readAskedSites(args.sites, args.rendererSource);
    const advice = await assertCellSourceMounts({
      name: args.name,
      rendererSource: args.rendererSource,
      workspaceId: cellWorkspaceId,
      declaredSites: sites,
    });
    // A placement that cannot land is refused now, before it becomes a
    // proposal a person approves and then sees fail. The view's name rides in
    // the proposal so the reviewer sees where the tile lands; whether the
    // APPROVER may write that view is checked again when it is approved.
    const placeOn = args.placeOn
      ? await checkCellPlacement(args.placeOn, {
          cellWorkspaceId,
          userId,
          permission: "read",
        })
      : undefined;
    // Route through the governance gate — it owns RBAC (workspace membership +
    // role, or the agent-join proposal for a non-member) AND the agent
    // propose/execute decision. No manual membership check: that would
    // hard-deny an agent the gate would otherwise let PROPOSE.
    const { checkPermissionOrPropose, proposedMessageFor } =
      await import("../../../utils/permission-check.js");
    const perm = await checkPermissionOrPropose({
      userId,
      agentUserId: agentUserId ?? undefined,
      workspaceId: cellWorkspaceId ?? undefined,
      subjectType: "cell",
      action: "define",
      source: "api",
      // The agent's own WHY, verbatim. Without it the gate stores no reasoning
      // at all — the reviewer then reads "No reason was given".
      ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
      data: {
        name: args.name,
        rendererSource: args.rendererSource,
        workspaceId: cellWorkspaceId,
        description: args.description ?? null,
        // Carried so the `cell/define` approve-executor materializes the
        // view-renderer affinity on approval, not just the source.
        ...(args.viewTypes ? { viewTypes: args.viewTypes } : {}),
        // Same reason as `viewTypes`: without it an APPROVED cell materializes
        // into the default `widget` slot — the reviewer approves an
        // entity-detail renderer and the pod writes a bento widget.
        ...(args.contentKind ? { contentKind: args.contentKind } : {}),
        // Where approving places the cell: the executor defines it AND adds
        // its tile to this view, in one act.
        ...(placeOn ? { placeOn } : {}),
        // What its frame declares it reads / writes: the reviewer sees it,
        // the executor stores it.
        ...declaredFields,
        // The websites approving it allows, in pod admin.
        ...(sites.length > 0 ? { sites } : {}),
      },
    });
    if ("denied" in perm && perm.denied) {
      return ok({ error: perm.reason, denied: true });
    }
    if (
      "proposalId" in perm &&
      perm.proposalId &&
      !("granted" in perm && perm.granted)
    ) {
      return ok({
        status: "proposed",
        message: proposedMessageFor(
          perm.proposalType,
          "Cell definition proposed for review (AI-generated renderer source is governed) — it materializes on approval."
        ),
        proposalId: perm.proposalId,
        summary: perm.summary,
        reviewPath: perm.reviewPath,
        reviewUrl: perm.reviewUrl,
        // The key approval will write: bind it with synap_promote_cell_to_renderer.
        typeKey: await resolveCellTypeKey(
          { name: args.name },
          cellWorkspaceId,
          await getDb()
        ),
        ...(perm.deduped ? { deduped: true } : {}),
        // Words, colour, accessibility: what the author can still fix.
        ...(advice.length > 0 ? { advice } : {}),
      });
    }
    // Granted (by the person's role, or by the pod's settings for an agent) →
    // apply inline via the ONE door.
    const { defineCell } =
      await import("../../../services/cells/define-cell.js");
    // The tile changes a view: for an agent, the settings on that decide.
    const placeNow = placeOn
      ? await agentMayPlace(placeOn, { userId, agentUserId })
      : false;
    const result = await defineCell({
      name: args.name,
      rendererSource: args.rendererSource,
      workspaceId: cellWorkspaceId,
      description: args.description,
      viewTypes: args.viewTypes,
      contentKind: args.contentKind,
      placeOn: placeNow ? args.placeOn : undefined,
      ...declaredFields,
      declaredSites: sites,
      userId,
    });
    const { requestCellSites } =
      await import("../../../services/cells/cell-sites-request.js");
    const siteRequest = await requestCellSites({
      cellId: result.id,
      asked: sites,
      userId,
      agentUserId,
      reasoning: readReasoning(args),
    });
    const placement =
      placeOn && !placeNow
        ? await requestCellPlacement({
            viewId: placeOn.viewId,
            cellId: result.id,
            typeKey: result.typeKey,
            userId,
            updateView: (change) =>
              ctx.caller.views.updateView({
                ...change,
                ...(agentUserId ? { agentUserId } : {}),
                ...(readReasoning(args)
                  ? { reasoning: readReasoning(args) }
                  : {}),
              }),
          })
        : undefined;
    return ok({
      status: result.changeType,
      ...result,
      ...(placement ? { placement } : {}),
      ...(siteRequest ? { siteRequest } : {}),
    });
  },
  synap_promote_cell_to_renderer: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId, caller } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // ONE door for every renderer target (`renderer-targets.ts`): a kind's
    // records (profileSlug, or target {kind:'profile', slug}), or one
    // capability, playbook or view (target {kind, id}).
    const target = readRendererTarget(args);
    if (typeof target === "string") return toolError(target);
    const slot = args.slot;
    const scope = args.scope ?? "workspace";
    const workspaceId = args.workspaceId ?? null;
    // The project of a `scope: 'project'` binding (0487); the write door
    // refuses it on any other scope.
    const projectId = args.projectId?.trim() || null;
    const clear = args.clear === true;
    const cellKey = args.cellKey;
    if (clear ? cellKey !== undefined : !cellKey) {
      return toolError(
        `Tool '${toolName}': pass cellKey to bind a cell, or clear: true (and no cellKey) to unbind the slot.`
      );
    }
    const problem = rendererTargetProblem(target.kind, slot, scope);
    if (problem) return toolError(`Tool '${toolName}': ${problem}`);
    const reasoning = readReasoning(args);
    const props = args.props;

    // ONE playbook's own look is an ATTACHED surface: the door is aliased
    // onto the surface door — a cell instance attached to the playbook in its slot, the slot's
    // earlier look taken off (`surface/create`); `clear` takes the slot's look
    // off (`surface/detach`). A VIEW's own look stays a renderer binding: a
    // view is not an anchor kind (`ANCHOR_KINDS`).
    if (target.kind === "playbook") {
      return promoteOntoAttachment(ctx, {
        anchor: { kind: "playbook", id: target.id },
        target: { kind: "playbook", id: target.id },
        slot,
        cellKey: clear ? null : cellKey!,
        props,
        workspaceId,
        reasoning,
      });
    }
    // ONE document's look (Look picker slice 3, `RENDERER_TARGETS.document`,
    // store `attaches`), ONE goal's Home (`RENDERER_TARGETS.track`) or ONE
    // session's page (`RENDERER_TARGETS.session`): the same alias, the cell attached in the object's
    // `detail` slot (made in the object's own space unless `workspaceId` names
    // another), the slot's earlier look taken off.
    if (
      target.kind === "document" ||
      target.kind === "track" ||
      target.kind === "session"
    ) {
      return promoteOntoAttachment(ctx, {
        anchor: { kind: target.kind, id: target.id },
        target: { kind: target.kind, id: target.id },
        slot,
        cellKey: clear ? null : cellKey!,
        props,
        workspaceId,
        reasoning,
      });
    }
    // A space's or a project's HOME is the surface attached in its `detail`
    // slot (lane H3, design "Home: one door"): the same alias, anchored to
    // the scope. A personal Home does not exist (founder, 8 Dec 2026): the
    // target has no `user` scope (`rendererTargetProblem` above refuses it).
    if (target.kind === "home") {
      const of = (await bindingSubjectKindOf(target, userId)) as
        "workspace" | "project";
      return promoteOntoAttachment(ctx, {
        anchor: { kind: of, id: target.id },
        target: { kind: "home", id: target.id },
        slot,
        cellKey: clear ? null : cellKey!,
        props,
        workspaceId: await (
          await import("../../../services/surfaces/scope-home.js")
        ).scopeHomeSpace({ kind: of, id: target.id }, workspaceId),
        reasoning,
      });
    }
    // Governed: for an AI agent each door returns `status: 'proposed'`
    // (binding an AI-generated cell as a durable renderer is consequential);
    // an operator auto-applies.
    let result: { status: string; proposalId: string | null };
    if (RENDERER_TARGETS[target.kind].store === "capability_pages") {
      // The capability page-set's ONE door, shared with the desktop's
      // `capabilities.setRenderer`. Same checks as the Hub door runs.
      await assertRendererTargetVisible(target, userId);
      let ref: RendererRef | null = null;
      if (cellKey) {
        await assertCellBindable({ cellKey, workspaceId, userId });
        ref = await cellRendererRefFor(cellKey, props, workspaceId);
      }
      result = await bindCapabilityRenderer({
        userId,
        ...(agentUserId ? { agentUserId } : {}),
        source: "intelligence",
        capabilityId: (target as { id: string }).id,
        workspaceId,
        // A capability's `pod` renderer is its own default, seen everywhere.
        scope: scope === "pod" ? "capability" : "workspace",
        pages: (stored) => withCapabilityPage(stored, slot, ref),
        ...(reasoning ? { reasoning } : {}),
      });
    } else {
      result = await caller.profiles.setRenderer({
        userId,
        workspaceId: workspaceId ?? undefined,
        // The row's subject kind: the target's own, or (a home) the kind its
        // id opens as, `workspace` or `project` (`renderer-targets.ts`).
        profileSlug: await bindingSubjectKindOf(target, userId),
        ...(target.kind === "profile" ? {} : { subjectId: target.id }),
        slot,
        ...(clear ? { clear: true } : { cellKey }),
        props,
        scope,
        ...(projectId ? { projectId } : {}),
        ...(agentUserId ? { agentUserId } : {}),
        // `profiles.setRenderer` has declared `reasoning` since it was written
        // and forwards it into the gate; this door never sent one.
        ...(reasoning ? { reasoning } : {}),
      });
    }
    if (result.status !== "applied") return ok({ ...result, target, slot });
    // Read back through the store's reader — what the target's page shows
    // now — so "applied" is a fact the agent can see, not a claim.
    const nowBound = await readBoundRenderer({
      target,
      slot,
      userId,
      workspaceId: scope === "workspace" ? workspaceId : null,
      ...(scope === "project" && projectId ? { projectId } : {}),
    });
    return ok({ ...result, target, slot, nowBound });
  },
  /**
   * Make a surface FOR one object: the body and its `attaches`
   * link in one governed act (`surface/create`), through the service tRPC
   * `surfaces.create` and Hub `POST /surfaces` call.
   */
  synap_create_surface: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId, sessionId } =
      ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const { createSurface } =
      await import("../../../services/surfaces/create.js");
    // A key bound to one space makes surfaces in that space only (H3).
    const { surfaceKeyRefusal } =
      await import("../../../services/surfaces/key-binding.js");
    const { resolveSurfaceAnchor } =
      await import("../../../services/surfaces/anchor.js");
    const named = await resolveSurfaceAnchor(userId, args.anchor);
    if (named.status === "refused") return surfaceAnswer(toolName, named);
    const { anchor } = named;
    const offKey = await surfaceKeyRefusal({
      keyWorkspaceId: ctx.keyWorkspaceId,
      userId,
      anchor,
      bodyWorkspaceId: ((args.spec ?? {}) as SurfaceSpec).workspaceId,
    });
    if (offKey) return surfaceAnswer(toolName, offKey);
    const spec = (args.spec ?? {}) as SurfaceSpec;
    // A document that is a new version of an existing one is an edit of it
    // (the rule of `synap_create_document`); a link has no body to edit.
    const whyNew = readWhyNew(args.whyNew);
    const siblings = await siblingGate(
      ctx,
      args.body === "document" && spec.url === undefined
        ? [
            surfaceDocument(ctx, {
              anchor,
              title: args.title,
              workspaceId: spec.workspaceId,
            }),
          ]
        : [],
      whyNew
    );
    if (siblings.refusal) return siblings.refusal;
    const reasoning = reasonWithWhyNew(readReasoning(args), whyNew);
    const outcome = await createSurface(
      {
        userId,
        agentUserId: agentUserId ?? null,
        sessionId: sessionId ?? null,
        ...(reasoning ? { reasoning } : {}),
        door: toolName,
      },
      {
        anchor,
        body: args.body,
        title: args.title,
        spec,
        ...(args.slot !== undefined ? { slot: args.slot } : {}),
        ...(args.label !== undefined ? { label: args.label } : {}),
      }
    );
    return surfaceAnswer(
      toolName,
      withSimilarWarning(outcome, siblings.similar)
    );
  },
  /**
   * Put an existing surface on one object, or take it off (`detach: true`):
   * `surface/attach` | `surface/detach`, the service tRPC and Hub REST call.
   */
  synap_attach_surface: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId, sessionId } =
      ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const { attachSurface, detachSurface } =
      await import("../../../services/surfaces/attach.js");
    const actor = {
      userId,
      agentUserId: agentUserId ?? null,
      sessionId: sessionId ?? null,
      ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
      door: toolName,
    };
    const { surface } = args;
    const { resolveSurfaceAnchor } =
      await import("../../../services/surfaces/anchor.js");
    const named = await resolveSurfaceAnchor(userId, args.anchor);
    if (named.status === "refused") return surfaceAnswer(toolName, named);
    const { anchor } = named;
    // A key bound to one space touches surfaces in that space only (H3).
    const { surfaceKeyRefusal } =
      await import("../../../services/surfaces/key-binding.js");
    const offKey = await surfaceKeyRefusal({
      keyWorkspaceId: ctx.keyWorkspaceId,
      userId,
      anchor,
      surface,
    });
    if (offKey) return surfaceAnswer(toolName, offKey);
    const outcome =
      args.detach === true
        ? await detachSurface(actor, { anchor, surface })
        : await attachSurface(actor, {
            anchor,
            surface,
            ...(args.slot !== undefined ? { slot: args.slot } : {}),
            ...(args.label !== undefined ? { label: args.label } : {}),
            ...(args.position !== undefined ? { position: args.position } : {}),
          });
    return surfaceAnswer(toolName, outcome);
  },
  /**
   * Put something on the person's screen: `showSurface`, the service Hub
   * `POST /ui/focus` calls. The person is the key's, never an argument.
   */
  synap_show_surface: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const { showSurface, surfaceOf } =
      await import("../../../services/surfaces/show.js");
    const result = await showSurface(
      { userId, agentUserId: agentUserId ?? null, keyType: ctx.keyType },
      surfaceOf(args.kind, args.id.trim())
    );
    if (!result.ok) return toolError(`Tool '${toolName}': ${result.message}`);
    return ok({
      shown: result.shown,
      ...(result.shown === "sent_to_screen"
        ? {
            note: "Sent to their desktop app. That is not proof they saw it.",
          }
        : {
            note:
              result.shown === "no_screen"
                ? "No desktop app of theirs is connected: give them the link or the answer in your reply."
                : "The pod could not tell whether a screen is connected: also say it in your reply.",
          }),
    });
  },
  synap_propose_app_from_playbook: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // The schema takes any string: the id's format is checked here.
    const playbookId = args.playbookId.trim();
    if (!isUuid(playbookId)) {
      return toolError(
        `Tool '${toolName}': playbookId must be a playbook's UUID (synap_list_playbooks).`
      );
    }
    // The playbook through its get door: the caller's own floor. A playbook
    // another person keeps in a space this caller is not in is "not found".
    let playbook: Awaited<ReturnType<typeof getPlaybookDoor>>;
    try {
      playbook = await getPlaybookDoor(playbookDoorIdentity(ctx), playbookId);
    } catch (err) {
      if (err instanceof TRPCError && err.code === "NOT_FOUND") {
        return ok({
          status: "refused",
          reasonCode: "PLAYBOOK_NOT_FOUND",
          message: `No playbook ${playbookId} that you can see.`,
          nextStep:
            "Find the playbook with synap_list_playbooks (or synap_match_playbooks), then call this with its id.",
        });
      }
      throw err;
    }
    if (playbook.kind !== "result") {
      return ok({ error: "error" in playbook ? playbook.error : "not found" });
    }
    const { readPlaybookAppFacts, proposePlaybookApp } =
      await import("../../../services/playbook-app/propose-app-from-playbook.js");
    const asked =
      ctx.confinedWorkspaceId ??
      // A blank workspaceId reads as not given.
      (args.workspaceId?.trim() || null);
    const facts = await readPlaybookAppFacts({
      playbook: playbook.result,
      workspaceId: asked,
      userId,
    });
    if ("status" in facts) return ok(facts);
    return ok(
      await proposePlaybookApp({
        facts,
        userId,
        agentUserId: agentUserId ?? null,
        sessionId: ctx.sessionId ?? null,
        reasoning: readReasoning(args) ?? null,
      })
    );
  },
  synap_promote_session_to_playbook: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId, caller } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // Governed via the regular `playbooks.promote` — agent → proposed,
    // operator → promoted.
    const result = await caller.playbooks.promote({
      userId,
      sessionId: args.sessionId,
      ...(agentUserId ? { agentUserId } : {}),
      ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
    });
    return ok(result);
  },
  synap_list_playbooks: async (ctx) => {
    const { toolName, args, apiKeyScopes, confinedWorkspaceId } = ctx;
    requireScope(apiKeyScopes, "mcp.read", toolName);
    // ONE playbook, in full: the get door (`playbooks.get`, the same one Hub
    // GET /playbooks/:id reaches), on the same user floor as the list — plus
    // the playbook seen whole as a Process (`process`, the ONE process read,
    // Process wave W2; no new tool): what starts it, steps, checks, what it
    // moves, its needs with coverage, skills, runs and health.
    // A blank playbookId reads as not given (the list).
    const playbookId = args.playbookId?.trim() || null;
    // RUNS DIGEST (task 4d23c009): how this playbook's runs went per stage,
    // instead of its definition: ~2k chars where reading the runs one by one
    // hit the reply cap (finding 18becda0).
    const runs = args.runs;
    if (runs !== undefined && !playbookId) {
      return toolError(
        `Tool '${toolName}': runs takes 'digest', with a playbookId.`
      );
    }
    if (playbookId) {
      const one = await getPlaybookDoor(playbookDoorIdentity(ctx), playbookId);
      if (one.kind !== "result") {
        return ok({
          error:
            "error" in one
              ? one.error
              : `Playbook ${playbookId} not found among your visible playbooks.`,
        });
      }
      if (runs === "digest") {
        // Withheld or failed is said, never a digest of zero runs.
        if (!runsDigestReadableByGrant(getRequestGrant())) {
          return ok({
            playbookId,
            runsDigest: null,
            runsDigestWithheld:
              "Your key's grant does not read this playbook's sessions.",
          });
        }
        try {
          return ok(
            await readRunsDigest(
              { userId: ctx.userId, agentUserId: ctx.agentUserId ?? null },
              one.result as {
                id: string;
                name?: string | null;
                stages?: unknown;
              }
            )
          );
        } catch (err) {
          logger.warn(
            { err, playbookId },
            "synap_list_playbooks: the runs digest read failed"
          );
          return ok({
            playbookId,
            runsDigest: null,
            runsDigestError: "The playbook's runs could not be read.",
          });
        }
      }
      const stages = Array.isArray(one.result.stages) ? one.result.stages : [];
      // `stagesRevision` vouches that THIS reply holds the stored stages
      // whole: a whole-list `synap_update_playbook` needs it back. The reply
      // cap drops it from a reply it has to cut (`WHOLE_READ_MARKS`).
      const revision = { stagesRevision: stagesRevision(stages) };
      // ITS STAGES IN PAGES (ticket 8493079e): `limit` / `offset` page the
      // stages alone, so a playbook too large for one reply reads whole.
      if (args.limit !== undefined || args.offset !== undefined) {
        const { page, paging } = pageSlice(
          stages,
          args,
          PLAYBOOK_STAGES_PAGE_DEFAULT,
          PLAYBOOK_STAGES_PAGE_MAX
        );
        return ok({
          id: one.result.id,
          name: one.result.name,
          // Its main text whole: a start's reply that had no room for it
          // sends the reader here (`buildMainTextSection`).
          goalTemplate: one.result.goalTemplate,
          stages: page,
          paging,
          ...(page.length === stages.length ? revision : {}),
        });
      }
      // A key whose grant does not read every part a process composes
      // (automations, sessions, skills, tools) gets the playbook alone, and
      // is told why: withheld, never an empty process.
      if (!processReadableByGrant(getRequestGrant())) {
        return ok({
          ...one.result,
          ...revision,
          process: null,
          processWithheld:
            "Your key's grant does not read every part of a process (its automations, sessions, skills and tools).",
        });
      }
      try {
        return ok({
          ...one.result,
          ...revision,
          process: await getProcessDoor(playbookDoorIdentity(ctx), playbookId),
        });
      } catch (err) {
        logger.warn(
          { err, playbookId },
          "synap_list_playbooks: the process read failed"
        );
        return ok({
          ...one.result,
          ...revision,
          process: null,
          processError: "The process could not be read.",
        });
      }
    }
    // User-floor catalog (member workspaces + pod-wide) through the shared list
    // door. Narrow only on an explicit/confined workspaceId — not advisory
    // focus (focus is a write default; catalog stays full user floor).
    const result = await listPlaybooksDoor(playbookDoorIdentity(ctx), {
      workspaceId: confinedWorkspaceId ?? null,
      status: args.status,
      limit: args.limit ?? PLAYBOOKS_PAGE_DEFAULT,
      cursor: args.cursor,
    });
    // How each of these has actually gone for this person — two queries for
    // the whole page (never one per row). A playbook with no closed run gets
    // no entry; zeroes would be noise. The SAME derivation the tRPC
    // `playbooks.scorecard` and the lessons scanner read.
    const scorecards = await computePlaybookScorecards(await getDb(), {
      playbookIds: result.playbooks.map((p) => p.id),
      userId: ctx.userId,
    });
    const rows = result.playbooks.map((p) => {
      const compact = compactScorecard(scorecards[p.id]!);
      return compact ? { ...p, scorecard: compact } : p;
    });
    // DEFAULT = the digest (founder's rule: a list returns what picks one; the
    // full object comes from a get). detail:'full' keeps the complete rows.
    // A page the reply cap would trim is fitted HERE, so `nextCursor` resumes
    // at the first row left out, never after the page's last row (report
    // 93d28c99): the cap alone would keep the door's cursor and skip rows.
    const cursorAfter = (row: unknown) => {
      const r = row as { createdAt: Date | string; id: string };
      return encodeDefinitionCursor({ at: new Date(r.createdAt), id: r.id });
    };
    if (args.detail === "full") {
      return ok(
        fitCursorPage(
          { ...result, playbooks: rows },
          "playbooks",
          rows,
          cursorAfter
        )
      );
    }
    return ok(
      fitCursorPage(
        {
          ...result,
          playbooks: rows.map((p) =>
            toPlaybookDigest(p as unknown as Record<string, unknown>)
          ),
          note: PLAYBOOKS_DIGEST_NOTE,
        },
        "playbooks",
        rows,
        cursorAfter
      )
    );
  },
  synap_match_playbooks: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId } = ctx;
    requireScope(apiKeyScopes, "mcp.read", toolName);
    // REFUSE A SIGNAL-LESS MATCH. Ranking needs something to rank AGAINST:
    // with no intentText, no profileSlug and no entityId, every active
    // playbook comes back at the ranker's floor score — a long, plausible,
    // meaningless list. Measured on the live pod: a caller that passed
    // `intent` instead of `intentText` got 15 candidates, all tied.
    //
    // This is the house error door (`toolError` → `isError: true` TEXT the
    // model can act on and retry, never a JSON-RPC crash), and the message
    // names the argument AND the other door, because "you gave me nothing" is
    // only useful to a caller who is told what to give.
    //
    // Boundary, stated: this catches a call with NO signal. A mistyped
    // argument alongside a real one (e.g. `intent` + `profileSlug`) still
    // ranks on what it understood — nothing in the MCP layer rejects an
    // unknown key today. See the report accompanying this change.
    // A blank string is no signal.
    const hasSignal = [args.intentText, args.profileSlug, args.entityId].some(
      (v) => v?.trim()
    );
    if (!hasSignal) {
      return toolError(
        `Tool '${toolName}' needs something to match against. Pass intentText (what the user said — note the spelling, not 'intent'), and/or profileSlug (the kind of thing, e.g. 'post'), and/or entityId. ` +
          `Without one of those every active playbook ties at the same score, which is not a match. To simply see the playbooks that exist, call synap_list_playbooks instead.`
      );
    }
    // READ: matchForEntity is a workspaceProcedure (needs a ctx workspace for
    // the facet lens) — "pod-wide" isn't available to it the way it is for
    // synap_ask. HONEST FALLBACK, same shape as synap_get_relations: when the
    // caller names an entityId but no workspaceId, the entity's OWN workspace
    // is the right lens — not an arbitrary member workspace, which matches
    // playbooks (and widens via facet slugs) against the wrong home. Only
    // fall back to the first-membership pick — and disclose it — when the
    // entity's workspace can't be resolved (no entityId, deleted, pod-global,
    // or not visible to this caller). That old pick is catalog-only, not a
    // write home, so it stays the honest floor for the entity-less case.
    let matchWsId = args.workspaceId;
    let autoPicked = false;
    let memberCount = 0;
    if (!matchWsId) {
      const resolved = await resolveEntityWorkspaceId(userId, args.entityId);
      matchWsId = resolved.workspaceId;
      autoPicked = resolved.autoPicked;
      memberCount = resolved.memberCount;
    }
    if (!matchWsId) return ok({ error: "No accessible workspace found" });
    const matchCtx = await createHubProtocolCallerContext(
      userId,
      apiKeyScopes,
      matchWsId,
      undefined,
      undefined,
      agentUserId
    );
    const matchCaller = playbooksRouter.createCaller(matchCtx);
    const profileSlug = args.profileSlug?.trim() || undefined;
    const matched = await matchCaller.matchForEntity({
      ...(profileSlug ? { profileSlug } : {}),
      entityId: args.entityId,
      workspaceId: matchWsId,
      // Ranks (rarity-weighted words) and returns only candidates with a
      // reason; each comes back with `score` + `reason` (suggest-routes.ts).
      ...(args.intentText?.trim()
        ? { intentText: args.intentText.slice(0, 2000) }
        : {}),
      // Project altitude (explicit, or the URL lens) — lifts a track template
      // above its session twin; never filters. Its uuid format is only
      // advertised, so a non-uuid is dropped here.
      ...(args.projectId && isUuid(args.projectId)
        ? { projectId: args.projectId }
        : {}),
    });
    // The agent door's envelope: default 5 rows, trimmed goals, no row carried
    // by a shared word alone (the UI keeps the full pool).
    const result = compactPlaybookMatches(matched, args.limit);
    // Words miss a wish said another way or in another language: with a
    // person's words, the rest of what can be started rides along by name.
    const also = args.intentText?.trim()
      ? await alsoStartable({
          userId,
          agentUserId,
          ranked: result,
          ...(args.entityId?.trim() ? { entityId: args.entityId } : {}),
        })
      : undefined;
    // Only reshape in the AMBIGUOUS case (auto-picked among several member
    // workspaces) — the explicit-workspaceId and resolved-entity-workspace
    // paths stay byte-identical to the prior array shape.
    if (autoPicked && memberCount > 1) {
      const note = matchScopeNote({
        entityGiven: !!args.entityId?.trim(),
        matchWsId,
        memberCount,
        projectId:
          args.projectId && isUuid(args.projectId) ? args.projectId : undefined,
      });
      return ok({
        playbooks: result,
        ...(also ? { alsoStartable: also } : {}),
        scopedWorkspaceId: matchWsId,
        note,
      });
    }
    return ok(also ? { playbooks: result, alsoStartable: also } : result);
  },
  synap_create_playbook: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, requestedWorkspaceId } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // WRITE: confined/explicit lens or advisory focus only — never membership[0].
    const outcome = await createPlaybookDoor(playbookDoorIdentity(ctx), {
      workspaceId: requestedWorkspaceId,
      name: args.name,
      goalTemplate: args.goalTemplate,
      description: args.description,
      reasoning: readReasoning(args),
      // The input's open stage objects, parsed for real by `playbooks.create`.
      stages: args.stages as PlaybookStageInput[] | undefined,
      status: args.status,
      // Agents name a kind by SLUG; the column is a record keyed `profileSlug`,
      // which is what the matcher and the dangling-slug guard both read.
      // `statusProperty` (the kind's lifecycle property a process owns) rides
      // in the same record — the stored shape `playbooks.create` validates
      // with `playbookSubjectProfileSchema`.
      ...(() => {
        const subjectProfile: Record<string, unknown> = {};
        // A blank slug names no kind.
        if (args.subjectProfileSlug?.trim()) {
          subjectProfile.profileSlug = args.subjectProfileSlug.trim();
        }
        if (args.statusProperty !== undefined) {
          subjectProfile.statusProperty = args.statusProperty;
        }
        return Object.keys(subjectProfile).length > 0 ? { subjectProfile } : {};
      })(),
      // `project` = a METHOD a project runs as a track.
      scope: args.scope,
      // A method's onboarding: declared params (a required one unanswered at
      // track start becomes a question owed to the person) and criteria.
      // Passed through untyped — `playbooks.create` validates both with the
      // ONE definition schema, so a malformed list is refused, never dropped.
      ...(args.params !== undefined
        ? { params: args.params as Record<string, unknown>[] }
        : {}),
      ...(args.criteria !== undefined
        ? {
            criteria: args.criteria as Parameters<
              typeof createPlaybookDoor
            >[1]["criteria"],
          }
        : {}),
      // The PROCESS contract's playbook-level half (activators,
      // humanOnlyStatuses, playbook output slots). Untyped here like
      // params/criteria: `playbooks.create` parses them with the ONE schema
      // set (`schemas/playbook-process.ts`) and folds them into
      // `subjectProfile`, so a malformed declaration is refused, never dropped.
      // Stage-level `subjectStatus` / `onApproved` / `gate` / `onFail` / `expectedOutputs`
      // ride inside `stages`, validated by `playbookStageSchema`.
      activators: args.activators,
      humanOnlyStatuses: args.humanOnlyStatuses,
      ...(args.expectedOutputs !== undefined
        ? {
            expectedOutputs: args.expectedOutputs as Parameters<
              typeof createPlaybookDoor
            >[1]["expectedOutputs"],
          }
        : {}),
      // The rules it follows, by ref: validated by `playbooks.create` with
      // `playbookGuidanceSchema`, so a bad ref is refused, never dropped.
      ...(args.guidance !== undefined
        ? {
            guidance: args.guidance as Parameters<
              typeof createPlaybookDoor
            >[1]["guidance"],
          }
        : {}),
      // Who runs it and the tools it needs: validated by `playbooks.create`
      // (`playbookRunnerSchema`, `requiresSchema`), refused, never dropped.
      ...(args.runner !== undefined
        ? {
            runner: args.runner as Parameters<
              typeof createPlaybookDoor
            >[1]["runner"],
          }
        : {}),
      requires: args.requires,
      // Its declared work type: validated by `playbooks.create`
      // (`playbookWorkSchema`), refused, never dropped.
      ...(args.work !== undefined
        ? {
            work: args.work as Parameters<typeof createPlaybookDoor>[1]["work"],
          }
        : {}),
      // What a run may use, "only these": validated by `playbooks.create`
      // (`playbookToolsSchema`, a stage list a subset), refused, never dropped.
      tools: args.tools,
      // The phrases that offer it (`metadata.triggers`): validated by
      // `playbooks.create` (`playbookTriggersSchema`), refused, never dropped.
      triggers: args.triggers,
    });
    return renderPlaybookDoorOutcome(
      outcome,
      userId,
      NEXT_SURFACE.createPlaybook
    );
  },
  /**
   * Edit an EXISTING playbook through the governed `playbooks.update` (via
   * `updatePlaybookDoor`) — an agent's edit is applied or proposed, as the
   * pod's settings say. Every field is passed through for that procedure's
   * `updateInputSchema` and the shared definition check to validate: a
   * malformed field is refused, never dropped.
   */
  synap_update_playbook: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    type Patch = Parameters<typeof updatePlaybookDoor>[1]["patch"];
    // `subjectProfile` is ONE stored record the patch REPLACES (process keys
    // are carried over by `playbooks.update`), so a `statusProperty` alone
    // would drop the stored kind: it needs its slug beside it.
    // A blank slug names no kind.
    const slug = args.subjectProfileSlug?.trim() || undefined;
    if (args.statusProperty !== undefined && !slug) {
      return ok({
        error: `statusProperty needs subjectProfileSlug beside it — the subject is replaced as one record. Pass both.`,
      });
    }
    const patch: Record<string, unknown> = {};
    for (const key of [
      "name",
      "description",
      "goalTemplate",
      "params",
      "stages",
      "criteria",
      "expectedOutputs",
      "activators",
      "humanOnlyStatuses",
      "guidance",
      "status",
      "scope",
      "runner",
      "requires",
      "work",
      "tools",
    ] as const satisfies ReadonlyArray<keyof Patch>) {
      if (args[key] !== undefined) patch[key] = args[key];
    }
    if (slug) {
      patch.subjectProfile = {
        profileSlug: slug,
        ...(args.statusProperty !== undefined
          ? { statusProperty: args.statusProperty }
          : {}),
      };
    }
    // `metadata.triggers`: the metadata patch is shallow-merged, so this
    // replaces the trigger list and keeps every other metadata key.
    if (args.triggers !== undefined) {
      patch.metadata = { triggers: args.triggers };
    }
    // STAGES against the stored list (tickets 8493079e, 2771d2bc): one stage
    // by key (`stageEdits`), or the whole list (`stages`) only from a read
    // that held it whole (`stagesRevision`): a list from a cut read would
    // delete the stages it lacked. See `services/playbooks/stage-edits.ts`.
    if (args.stages !== undefined || args.stageEdits !== undefined) {
      if (args.stages !== undefined && args.stageEdits !== undefined) {
        return ok({
          error: "Pass `stages` (the whole list) or `stageEdits`, not both.",
        });
      }
      const one = await getPlaybookDoor(
        playbookDoorIdentity(ctx),
        args.playbookId
      );
      if (one.kind !== "result") {
        return ok({ error: "error" in one ? one.error : "Not found." });
      }
      const storedStages = Array.isArray(one.result.stages)
        ? one.result.stages
        : [];
      const read = args.stagesRevision;
      if (read !== undefined && read !== stagesRevision(storedStages)) {
        return ok({
          error:
            "The stages changed since your read (`stagesRevision` no longer matches): read the playbook again.",
        });
      }
      if (
        args.stages !== undefined &&
        storedStages.length > 0 &&
        read === undefined
      ) {
        return ok({
          error: `\`stages\` replaces all ${storedStages.length} stored stages, so it needs the \`stagesRevision\` of a read that held them whole (a read cut to fit carries none). To change some stages, use \`stageEdits\`.`,
        });
      }
      if (args.stageEdits !== undefined) {
        const edited = applyStageEdits(storedStages, args.stageEdits);
        if (!edited.ok) return ok({ error: edited.error });
        patch.stages = edited.stages;
      }
    }
    const reasoning = readReasoning(args);
    if (reasoning) patch.reasoning = reasoning;
    const outcome = await updatePlaybookDoor(playbookDoorIdentity(ctx), {
      playbookId: args.playbookId,
      patch: patch as Patch,
    });
    return renderPlaybookDoorOutcome(outcome, userId);
  },
  synap_create_view: async (ctx) => {
    const {
      toolName,
      args,
      userId,
      apiKeyScopes,
      agentUserId,
      caller,
      requestedWorkspaceId,
      confinedWorkspaceId,
    } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // A view FOR one object (`attachTo`) is made by the surface door: the
    // view and its `attaches` link in one governed act. Without
    // it, the view's anchor is its space or project pin, as before.
    if (args.attachTo !== undefined) {
      if (args.initialContent !== undefined) {
        return toolError(
          `Tool '${toolName}': initialContent is not taken with attachTo. Make the board for the object, then add shapes with synap_place_on_board.`
        );
      }
      const { createSurface } =
        await import("../../../services/surfaces/create.js");
      const type = args.type;
      const { resolveSurfaceAnchor } =
        await import("../../../services/surfaces/anchor.js");
      const named = await resolveSurfaceAnchor(userId, args.attachTo);
      if (named.status === "refused") return surfaceAnswer(toolName, named);
      const { anchor } = named;
      // A key bound to one space makes surfaces in that space only (H3).
      const { surfaceKeyRefusal } =
        await import("../../../services/surfaces/key-binding.js");
      const offKey = await surfaceKeyRefusal({
        keyWorkspaceId: ctx.keyWorkspaceId,
        userId,
        anchor,
        bodyWorkspaceId: requestedWorkspaceId
          ? (confinedWorkspaceId ?? requestedWorkspaceId)
          : undefined,
      });
      if (offKey) return surfaceAnswer(toolName, offKey);
      const outcome = await createSurface(
        {
          userId,
          agentUserId: agentUserId ?? null,
          sessionId: ctx.sessionId ?? null,
          ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
          door: toolName,
        },
        {
          anchor,
          body:
            type === "bento" || type === "whiteboard"
              ? type
              : ("view" as const),
          title: args.name,
          spec: {
            ...(type !== "bento" && type !== "whiteboard"
              ? { viewType: type }
              : {}),
            ...(args.config ? { config: args.config } : {}),
            ...(requestedWorkspaceId
              ? { workspaceId: confinedWorkspaceId ?? requestedWorkspaceId }
              : {}),
          },
        }
      );
      return surfaceAnswer(toolName, outcome);
    }
    // A blank projectId reads as not given.
    const projectId = args.projectId?.trim() || undefined;
    // A PROJECT view spans the project's workspaces: with a projectId and no
    // explicit workspaceId, the agent's advisory focus must NOT pin it to one
    // workspace — only an explicit id or a service-key clamp does (W2a).
    const workspaceId = projectId
      ? (confinedWorkspaceId ?? null)
      : requestedWorkspaceId;
    if (!workspaceId && !projectId) {
      return ok({
        error:
          "workspaceId or projectId is required — a view lives in a workspace, or is pinned to a project (it then reads across the project's workspaces).",
      });
    }
    const result = await caller.views.createView({
      userId,
      // Confined workspace (service-key clamp) — not the raw model-supplied id.
      workspaceId,
      name: args.name,
      type: args.type,
      profileId: args.profileId,
      config: args.config,
      // Canvas seed for type: "whiteboard" — the only door that can put shapes
      // on a board at create time. Undefined for every structured view.
      ...(args.initialContent !== undefined
        ? { initialContent: args.initialContent }
        : {}),
      ...(agentUserId ? { agentUserId } : {}),
      ...(args.expectedLabel !== undefined
        ? { expectedLabel: args.expectedLabel }
        : {}),
      ...(projectId ? { projectId } : {}),
      ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
    });
    return ok(result);
  },
  synap_list_views: async (ctx) => {
    const {
      toolName,
      args,
      userId,
      apiKeyScopes,
      caller,
      confinedWorkspaceId,
    } = ctx;
    requireScope(apiKeyScopes, "mcp.read", toolName);
    // The visible floor (every view the caller can see, not only their own)
    // lives in hub listViews — do not narrow it to the owner here.
    // Narrow only on an explicit/confined workspaceId — not advisory focus
    // (focus is a write default; catalog stays full user floor unless asked).
    const projectId = args.projectId || undefined;
    if (projectId) {
      const badId = fullUuidError(toolName, "projectId", projectId);
      if (badId) return badId;
    }
    const result = await caller.views.listViews({
      userId,
      workspaceId: confinedWorkspaceId ?? null,
      ...(projectId ? { projectId } : {}),
      type: args.type,
      profileId: args.profileId,
      withHidden: true,
    });
    const listed = Array.isArray(result) ? result : result.views;
    if (!Array.isArray(listed)) return ok(result);
    const hidden = Array.isArray(result) ? 0 : result.hiddenByExtensions;
    const left = hidden > 0 ? { hiddenViews: hiddenViewsNote(hidden) } : {};
    const { page, paging } = pageSlice(
      listed as Array<Record<string, unknown>>,
      args,
      VIEWS_PAGE_DEFAULT,
      LIST_PAGE_MAX
    );
    if (args.detail === "full") return ok({ views: page, ...paging, ...left });
    return ok({
      views: page.map(toViewDigest),
      ...paging,
      ...left,
      note: VIEWS_DIGEST_NOTE,
    });
  },
  synap_update_view_content: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId, caller } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // The schema takes "": a blank viewId is refused here.
    const viewId = args.viewId.trim() || undefined;
    if (!viewId) {
      return ok({
        error:
          "viewId is required — the UUID of the whiteboard view to update.",
      });
    }
    const version = args.version;
    // The content FORMAT version (`ViewContentSchema`: literal 1). It never
    // was a lock: `baseContentVersion` is.
    if (version !== 1) {
      return toolError(
        `Tool '${toolName}': version is the content format version and is always 1 (it does not protect against overwriting; baseContentVersion does).`
      );
    }
    const baseContentVersion = args.baseContentVersion.trim();
    if (!baseContentVersion) {
      return toolError(
        `Tool '${toolName}': baseContentVersion is required: read the board first (synap_read_board) and pass its contentVersion, so a board changed since is never overwritten.`
      );
    }
    const store = args.store;
    try {
      const result = await caller.views.updateContent({
        userId,
        viewId,
        store,
        ...(args.elements !== undefined ? { elements: args.elements } : {}),
        ...(args.embeddedEntities !== undefined
          ? { embeddedEntities: args.embeddedEntities }
          : {}),
        version,
        baseContentVersion,
        ...(agentUserId ? { agentUserId } : {}),
        ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
      });
      return ok(result);
    } catch (err) {
      // A changed or unreadable board: the reason and the current version,
      // as words the agent acts on (nothing was written).
      if (
        err instanceof TRPCError &&
        (err.code === "CONFLICT" || err.code === "PRECONDITION_FAILED")
      ) {
        return toolError(`Tool '${toolName}' wrote nothing: ${err.message}`);
      }
      throw err;
    }
  },
  /**
   * THE board write — the twin of Hub `POST /whiteboards/:viewId/placements`:
   * both call `placeOnBoard`. New shapes appear at once (an agent's marked
   * pending for the person to keep); changing or removing shapes is a
   * proposal by default. A refusal is a tool error naming its `reason`.
   */
  synap_place_on_board: async (ctx) => {
    const {
      toolName,
      args,
      userId,
      apiKeyScopes,
      agentUserId,
      keyWorkspaceId,
    } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const {
      PlaceOnBoardRequestSchema,
      BoardPlaceSchema,
      BOARD_NAMED_TWICE_MESSAGE,
    } = await import("@synap-core/types/whiteboard");
    // The board: by its id, or by the place it belongs to (made by the first
    // placement). Exactly one; a blank viewId counts as none.
    const viewId = args.viewId?.trim() || undefined;
    if (viewId && args.place !== undefined)
      return toolError(`Tool '${toolName}': ${BOARD_NAMED_TWICE_MESSAGE}`);
    let place: import("@synap-core/types/whiteboard").BoardPlace | undefined;
    if (viewId) {
      const badId = fullUuidError(toolName, "viewId", viewId);
      if (badId) return badId;
    } else if (args.place !== undefined) {
      const parsedPlace = BoardPlaceSchema.safeParse(args.place);
      if (!parsedPlace.success) {
        return toolError(
          `Tool '${toolName}': place: ${parsedPlace.error.issues
            .map((i) => `${i.path.join(".") || "place"}: ${i.message}`)
            .join("; ")}`
        );
      }
      place = parsedPlace.data;
    } else {
      return toolError(
        `Tool '${toolName}': name the board: viewId (synap_list_views) or place ({kind: pod|space|project|junction, workspaceId?, projectId?}).`
      );
    }
    // The board request's own schema (shared with Hub REST), stricter than
    // the open objects the input advertises.
    const { viewId: _viewId, place: _place, ...request } = args;
    const parsed = PlaceOnBoardRequestSchema.safeParse(request);
    if (!parsed.success) {
      return toolError(
        `Tool '${toolName}': ${parsed.error.issues
          .map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`)
          .join("; ")}`
      );
    }
    const { placeOnBoard, BoardPlaceError } =
      await import("../../../services/whiteboards/place-on-board.js");
    try {
      return ok(
        await placeOnBoard({
          ...(viewId ? { viewId } : { place }),
          userId,
          agentUserId: agentUserId ?? null,
          confinedWorkspaceId: keyWorkspaceId ?? null,
          request: {
            ...parsed.data,
            ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
          },
        })
      );
    } catch (err) {
      if (err instanceof BoardPlaceError) {
        return toolError(
          `Tool '${toolName}' could not place on the board (reason: ${err.reason}): ${err.message}`
        );
      }
      throw err;
    }
  },
  /**
   * Edit an existing view's name and/or config through the Hub's governed
   * `updateView` (the same door as `PATCH /api/hub/views/:id`): it checks the
   * config against the view's type and, for a bento, the widget catalog,
   * BEFORE the gate, then files `view.update` (a proposal for an agent).
   */
  synap_update_view: async (ctx) => {
    const {
      toolName,
      args,
      userId,
      apiKeyScopes,
      agentUserId,
      caller,
      confinedWorkspaceId,
    } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // The schema takes "": a blank viewId is refused, a blank name is no change.
    const viewId = args.viewId.trim() || undefined;
    if (!viewId) {
      return ok({
        error: "viewId is required — the UUID of the view to edit.",
      });
    }
    const name = args.name?.trim() || undefined;
    const config = args.config;
    if (!name && !config) {
      return ok({ error: "Provide name and/or config to change." });
    }
    const result = await caller.views.updateView({
      userId,
      viewId,
      // A service key confined to one space edits only that space's views:
      // the door refuses a view of another space (FORBIDDEN).
      ...(confinedWorkspaceId ? { workspaceId: confinedWorkspaceId } : {}),
      ...(name ? { name } : {}),
      ...(config ? { config } : {}),
      ...(agentUserId ? { agentUserId } : {}),
      ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
    });
    return ok(result);
  },
  // `synap_list_widgets` is its old name and answers through this same
  // handler (`tool-aliases.ts`).
  synap_list_cells: async (ctx) => {
    const { toolName, args, apiKeyScopes, caller, confinedWorkspaceId } = ctx;
    requireScope(apiKeyScopes, "mcp.read", toolName);
    const { discoverRenderables, discoverFences } =
      await import("../../../services/cells/renderables.js");
    const workspaceId = confinedWorkspaceId ?? args.workspaceId ?? null;
    // `placement` is the parameter; `surface` its old name, still accepted.
    const placement =
      (args.placement ?? args.surface) === "document" ? "document" : "bento";
    // The hub door returns the ONE catalog: built-ins (in-process) ∪ this
    // pod's installed / AI-defined cells (services/cells/renderables.ts).
    const rows = await caller.widgetDefinitions.listWidgetDefs({ workspaceId });
    const { page: cellPage, paging: cellPaging } = pageSlice(
      discoverRenderables(rows, placement),
      args,
      WIDGETS_PAGE_DEFAULT,
      LIST_PAGE_MAX
    );
    return ok({
      placement,
      cells: cellPage,
      ...cellPaging,
      // Content languages (```mermaid, ```math, code) are fences, not
      // directives — the catalog's fence rows, a document-only answer.
      ...(placement === "document" ? { fences: discoverFences() } : {}),
      notes:
        placement === "document"
          ? [
              "Never guess a key — use this list.",
              "exampleDirective is the document embed grammar: attributes carry ONLY the cellKey, props go in a ```json block, and the paragraph after it is the fallback shown where the live cell cannot render.",
              "fences are content languages written as a fenced block (```mermaid, ```math); their source IS the content. There is no ```chart fence — a chart is a synap-cell.",
              "binding.default says how the data travels: query = live from the pod.",
            ]
          : [
              "Never guess a cell key — use this list.",
              "view requires config.viewId (a saved view UUID). A profileSlug is not enough — use entity-list for that.",
              "Counts: stat-card + profileSlug. Legacy aliases (view-*, entity-count) still render but are not listed — never write them.",
            ],
    });
  },
  synap_post_message: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // A COMMENT goes through the comments door (the object's ONE room,
    // floored on the object) — not a second path into the room.
    const comment = args.comment;
    if (comment) {
      if (args.channelId || args.toSessionId || args.intent) {
        return toolError(
          `Tool '${toolName}': pass either channelId / toSessionId (a post) or comment (a comment on an object), not both.`
        );
      }
      // A QUESTION in a comment is one session ask at that passage, and the
      // thread root points to it (`askInComment`).
      if (args.kind === "question" || args.ask !== undefined) {
        if (
          !agentUserId ||
          comment.anchor === undefined ||
          comment.replyTo !== undefined
        ) {
          return toolError(
            `Tool '${toolName}': a question in a comment starts a thread: pass comment.anchor (no replyTo), with an agent key. In a thread already open, reply in words.`
          );
        }
        if (args.slotLabel !== undefined || args.resolvesWhen !== undefined) {
          return toolError(
            `Tool '${toolName}': a question in a comment files its own ask: slotLabel and resolvesWhen do not go with comment.`
          );
        }
        const parsedAsk = AskSchema.optional().safeParse(args.ask);
        if (!parsedAsk.success) {
          return toolError(
            `Tool '${toolName}': invalid ask — ${parsedAsk.error.issues[0]?.message ?? "does not match the ask schema"}.${ASK_SKILL_HINT}`
          );
        }
        const namedSessionId: unknown = args.sessionId;
        if (
          namedSessionId !== undefined &&
          typeof namedSessionId !== "string"
        ) {
          return toolError(`Tool '${toolName}': sessionId must be a string.`);
        }
        const { askInComment } =
          await import("../../../services/comments/comments.js");
        const { ask, posted } = await askInComment({
          userId,
          agentUserId,
          anchor: comment.anchor as never,
          content: args.content,
          ...(parsedAsk.data ? { ask: parsedAsk.data } : {}),
          idempotencyKey: args.idempotencyKey,
          ...(namedSessionId ? { namedSessionId } : {}),
          verifiedSessionId: ctx.sessionId,
        });
        if (ask.status !== "asked" || !posted) {
          return ok({ success: false, ...ask });
        }
        const { sessionId, slotKey } = ask.askRef;
        return ok({
          success: true,
          ...posted,
          status: "asked",
          sessionId,
          slotKey,
          ...sessionReviewUrlField(sessionId),
          next: `Wait for the answer with synap_wait_for_answer({sessionId: "${sessionId}"}).`,
        });
      }
      const { postComment } =
        await import("../../../services/comments/comments.js");
      const posted = await postComment({
        userId,
        ...(agentUserId ? { agentUserId } : {}),
        ...(comment.anchor !== undefined
          ? { anchor: comment.anchor as never }
          : {}),
        ...(comment.replyTo !== undefined ? { parentId: comment.replyTo } : {}),
        content: args.content,
        idempotencyKey: args.idempotencyKey,
      });
      return ok({
        success: true,
        ...posted,
        ...(args.answers
          ? { warnings: ["answers goes with channelId: not recorded."] }
          : {}),
      });
    }
    // A COORDINATION POST — a typed message to ANOTHER session's agent
    // (`intent` / `toSessionId`). The pod derives the sender, the target room
    // and whether it may wake anyone (`services/messaging/session-post.ts`);
    // it never notifies the person and never starts a pod-agent turn.
    if (args.intent !== undefined || args.toSessionId !== undefined) {
      if (
        args.kind === "question" ||
        args.slotLabel !== undefined ||
        args.ask !== undefined ||
        args.triggerAI === true
      ) {
        return toolError(
          `Tool '${toolName}': a message to another session is for its agent — kind 'question', slotLabel, ask and triggerAI are for the person, in your own session's room.`
        );
      }
      const { resolveSessionPost, sessionPostDeliveryNote } =
        await import("../../../services/messaging/session-post.js");
      const resolved = await resolveSessionPost({
        userId,
        agentUserId,
        intent: args.intent,
        toSessionId: args.toSessionId,
        channelId: args.channelId,
        fromSessionId: args.fromSessionId,
        refs: args.refs,
        cause: args.cause,
      });
      const { postChannelMessage } =
        await import("../../../services/messaging/post-message.js");
      const posted = await postChannelMessage({
        idempotencyKey: args.idempotencyKey,
        channelId: resolved.channelId,
        content: args.content,
        role: args.role,
        kind: "update",
        userId,
        ...(agentUserId ? { agentUserId } : {}),
        sessionPost: resolved.meta,
        settleSessionPost: resolved.settle,
        ...(args.answers ? { answers: args.answers } : {}),
      });
      // The wake was decided in the insert's transaction (`settle`).
      const { meta } = resolved;
      const note = sessionPostDeliveryNote(meta);
      return ok({
        ...posted,
        sessionPost: {
          intent: meta.intent,
          from: { sessionId: meta.from.sessionId },
          to: meta.to,
          hop: meta.hop,
          wake: meta.wake,
          ...(meta.wakeHeld ? { wakeHeld: meta.wakeHeld } : {}),
        },
        ...(note ? { note } : {}),
      });
    }
    if (args.channelId === undefined) {
      return toolError(
        `Tool '${toolName}' needs channelId (or toSessionId, to message another session; or comment, to comment on a document or entity).`
      );
    }
    // A question's typed ASK — parsed with the ONE ask schema BEFORE posting,
    // so a malformed ask refuses the call instead of posting a question the
    // slot cannot carry. Only meaningful on a question about a slot.
    let ask: SlotAsk | undefined;
    if (args.ask !== undefined) {
      if (args.kind !== "question") {
        return toolError(
          `Tool '${toolName}': ask goes with kind 'question' — it becomes that question's ask.`
        );
      }
      // The ONE ask schema (per-mode rules), stricter than the open object
      // the input advertises (`ASK_INPUT`).
      const parsedAsk = AskSchema.safeParse(args.ask);
      if (!parsedAsk.success) {
        return toolError(
          `Tool '${toolName}': invalid ask — ${parsedAsk.error.issues[0]?.message ?? "does not match the ask schema"}.${ASK_SKILL_HINT}`
        );
      }
      ask = parsedAsk.data as SlotAsk;
    }
    if (args.resolvesWhen !== undefined && args.kind !== "question") {
      return toolError(
        `Tool '${toolName}': resolvesWhen goes with kind 'question' — it closes that question on its own.`
      );
    }
    // WHAT ANSWERS IT WITHOUT THE PERSON (A7), checked BEFORE posting: a
    // question whose fact already happened is NOT ASKED (nothing is posted,
    // nothing handed over, no push).
    let resolvesWhen: ResolvesWhenArg | undefined;
    let derivedNote: string | undefined;
    let lifeWarning: string | undefined;
    if (agentUserId && args.kind === "question" && args.slotLabel?.trim()) {
      const [{ vetRoomQuestionResolvesWhen }, { derivedResolvesWhenNote }] =
        await Promise.all([
          import("../../../services/focus-sessions/room-question-slot.js"),
          import("../../../services/focus-sessions/ask-resolves-when.js"),
        ]);
      const life = await vetRoomQuestionResolvesWhen({
        channelId: args.channelId,
        slotLabel: args.slotLabel,
        userId,
        ...(ask ? { ask } : {}),
        resolvesWhen: args.resolvesWhen,
      });
      if (life.status === "refused") {
        return toolError(`Tool '${toolName}': ${life.reason}`);
      }
      if (life.status === "already") {
        return ok({
          status: "not_asked",
          posted: false,
          slotLabel: args.slotLabel,
          resolvesWhen: life.resolvesWhen,
          message: `${life.line} Nothing was posted.`,
        });
      }
      if (life.status === "none" && life.warning) lifeWarning = life.warning;
      if (life.status === "ok") {
        resolvesWhen = life.resolvesWhen;
        if (life.derived) derivedNote = derivedResolvesWhenNote(resolvesWhen);
      }
    }
    const { postChannelMessage } =
      await import("../../../services/messaging/post-message.js");
    const result = await postChannelMessage({
      // Idempotency: an explicit key (or the door's content-hash fallback)
      // makes a retry of a "failed" post return the prior message, not a dupe.
      idempotencyKey: args.idempotencyKey,
      channelId: args.channelId,
      content: args.content,
      role: args.role,
      triggerAI: args.triggerAI === true,
      // 'question' pushes the person (session rooms); anything else is an
      // in-app 'update'. Validated by the tool schema's enum.
      kind: args.kind === "question" ? "question" : "update",
      // The owed slot a question is about — the owner's reply is recorded on it.
      slotLabel: args.slotLabel,
      ...(ask ? { ask } : {}),
      ...(args.answers ? { answers: args.answers } : {}),
      ...(resolvesWhen ? { resolvesWhen } : {}),
      // With no slotLabel the post service vets it on the ask it files.
      ...(!args.slotLabel && args.resolvesWhen !== undefined
        ? { resolvesWhen: args.resolvesWhen as never }
        : {}),
      userId,
      // `userId` is the human OWNER even on an agent key. Pass the agent
      // principal so the row records WHICH agent posted — otherwise every agent
      // in a shared channel writes an identical-looking message.
      ...(agentUserId ? { agentUserId } : {}),
    });
    // A question for the person: the one link to the session that holds it.
    const askedOnSession =
      args.kind === "question"
        ? (result.slot?.sessionId ??
          (
            await (
              await import("../../../services/messaging/room-session.js")
            ).resolveRoomSession(args.channelId)
          )?.id)
        : undefined;
    return ok({
      ...result,
      ...sessionReviewUrlField(askedOnSession),
      ...(resolvesWhen ? { resolvesWhen } : {}),
      ...(derivedNote ? { derived: derivedNote } : {}),
      // A derived proposal already decided: posted anyway, the asker warned.
      ...(lifeWarning
        ? { warnings: [...(result.warnings ?? []), lifeWarning] }
        : {}),
    });
  },
  synap_revise_proposal: async (ctx) => {
    // `agentUserId` is the ACTING AGENT principal (RFC 8693 `act`) — the same
    // field every other `synap_*` write handler destructures, and the ONE this
    // one was missing. Without it the door could only ever present the HUMAN as
    // the actor, so an agent amending its own pending proposal was gated by the
    // human REVIEWER ladder it has no business satisfying. Enables the author
    // rung in `mergeProposalRevision`; never fed to the reviewer ladder.
    const { toolName, args, userId, apiKeyScopes, agentUserId } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    if (
      args.summary === undefined &&
      args.reasoning === undefined &&
      args.patch === undefined
    ) {
      return ok({
        error: "Provide at least one of: summary, reasoning, patch",
      });
    }
    // `patch` lets an agent amend WHAT WILL BE CREATED, not just the narrative
    // a human reads. Its shape (fields or textEdits) is parsed by the input;
    // only the keys the revise core reads are passed on.
    const patch: ProposalRevisionPatch | undefined = args.patch && {
      kind: args.patch.kind,
      fields: args.patch.fields ?? {},
      ...(args.patch.textEdits
        ? {
            textEdits: args.patch.textEdits.map(({ field, find, replace }) => ({
              field,
              find,
              replace,
            })),
          }
        : {}),
    };
    // Short-id parity with the sibling `synap_reject_proposal`: accepts the
    // 8-char id `synap_list_proposals` / the CLI prints, not just a full uuid
    // (a bare prefix in a `WHERE id = $1` uuid lookup throws).
    const proposalId = await resolveProposalId(userId, args.proposalId);
    // AUTHORITY: unlike `reject` (which routes through
    // `proposalsRouter.createCaller().reject()`), this door cannot go through
    // the tRPC `proposals.revise` procedure — that one's input has no
    // `summary`/`reasoning` and applies an ENVELOPE data patch, so it cannot
    // express a summary/reasoning-only revision. The reviewer-authority
    // predicate therefore lives INSIDE the shared revise core
    // (`mergeProposalRevision`, which `reviseProposal` wraps), so this door, the
    // Hub door and the tRPC door are gated by the ONE ladder
    // (`computeCanReviewApproval`) and cannot drift apart.
    const { reviseProposal } =
      await import("../../../services/proposals/proposals-service.js");
    const redecision = await reviseProposal({
      proposalId,
      summary: args.summary,
      reasoning: args.reasoning,
      patch,
      actorId: userId,
      // The author rung: authorizes an agent amending the proposal IT authored.
      ...(agentUserId ? { actingAgentUserId: agentUserId } : {}),
    });
    // Say where it stands now: an agent's own graph revision is decided again
    // and may have been applied (status `auto_approved`, with its ids).
    return ok({
      success: true,
      proposalId,
      ...revisionReplyFields(redecision),
    });
  },
  synap_reject_proposal: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // Accepts the 8-char short id `synap_list_proposals` / the CLI print, not
    // just a full uuid (a bare prefix in a `WHERE id = $1` uuid lookup throws).
    const resolvedProposalId = await resolveProposalId(userId, args.proposalId);
    const rejectCtx = await createHubProtocolCallerContext(
      userId,
      apiKeyScopes,
      undefined,
      undefined,
      undefined,
      agentUserId
    );
    const { proposalsRouter } = await import("../../proposals.js");
    const rejectCaller = proposalsRouter.createCaller(
      rejectCtx as Parameters<typeof proposalsRouter.createCaller>[0]
    );
    // YOUR OWN proposal is WITHDRAWN, not rejected (plan 8032a127 D2). An agent
    // taking back a write it now knows is wrong is the proposer retracting,
    // which `withdrawn` means and nothing scores; a reject is a reviewer's
    // judgement on the agent's work and lowers its approve rate. Agents were
    // told to "withdraw" with this tool, so each did the right thing and
    // scored itself down. Anyone else's stays a reject, with its reviewer
    // authority. This read only ROUTES, through the caller's own floor: the
    // withdraw door re-checks the author, and an unreadable row is rejected.
    const [filed] = agentUserId
      ? await scopedDb(AccessContext.operator({ userId })).findMany<{
          agentUserId: string | null;
          workspaceId: string | null;
          targetType: string | null;
          targetId: string | null;
        }>(proposals, {
          where: eq(proposals.id, resolvedProposalId),
          columns: {
            agentUserId: true,
            workspaceId: true,
            targetType: true,
            targetId: true,
          },
        })
      : [];
    if (agentUserId && filed?.agentUserId === agentUserId) {
      // The key's grant still bounds this tool: a key that may not reject a
      // proposal here may not take one back here either (the same right, on
      // the proposal's own space, project and object, that the reject door
      // asks), so routing to the withdraw never widens what the key can do.
      // Its project is where its TARGET is filed now, never the proposal's
      // `project_id`, a provenance tag (`access/proposal-target-place.ts`).
      const { targetProjectIds } = await withProposalTargetPlace(filed);
      await assertKeyMayWrite({
        subjectType: "proposal",
        action: "reject",
        workspaceId: filed.workspaceId,
        storedProjectIds: targetProjectIds,
        data: { entityId: filed.targetId },
      });
      await rejectCaller.withdraw({
        proposalId: resolvedProposalId,
        reason: args.reason,
      });
      return ok({
        success: true,
        proposalId: resolvedProposalId,
        status: "withdrawn",
        message: "withdrawn: yours, not scored",
        ...(args.reasonCode !== undefined
          ? {
              note: "reasonCode is not kept on a withdrawal (only `reason` is).",
            }
          : {}),
      });
    }
    await rejectCaller.reject({
      proposalId: resolvedProposalId,
      reason: args.reason,
      // Structured cause (0232): the input's enum is PROPOSAL_REJECTION_REASONS.
      reasonCode: args.reasonCode,
    });
    return ok({
      success: true,
      proposalId: resolvedProposalId,
      status: "rejected",
    });
  },
  synap_create_skill: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId, sessionId } =
      ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // The schema takes "": a blank name is refused here.
    if (args.name.trim() === "") {
      return ok({ error: "name is required" });
    }
    // A skill is Documentation (always) + OPTIONAL code — the router derives
    // `kind` from code presence (`skills.ts`: hasCode ? "code" : "instruction").
    // So this door requires documentation-or-code, never code specifically: a
    // prose-only skill is a first-class teaching skill that `synap_load_skill`
    // resolves BY SLUG, which is why `slug` is required when there is no code.
    // Blank code, body or slug reads as not given.
    const skillCode = args.code?.trim() ? args.code : undefined;
    const skillBody = args.body?.trim() ? args.body : undefined;
    const skillSlug = args.slug?.trim() || undefined;
    // The ONE authoring rule (documentation-or-code, a slug for a teaching
    // skill, the slug's shape) — shared with Hub REST and capture `skills[]`.
    const authoringProblem = skillAuthoringProblem({
      body: skillBody,
      code: skillCode,
      slug: skillSlug,
    });
    if (authoringProblem) return ok({ error: authoringProblem });
    const skillWorkspaceId = args.workspaceId;
    // Same bound as `skills.create` (1..300 s): the tool's input holds it.
    const timeoutSeconds = args.timeoutSeconds;
    // `requiredTools` are tool NAMES (as synap_list_capabilities lists them),
    // resolved under the same visibility + lens `synap_create_verb` uses for
    // its parent tool. An unknown name is refused, never dropped.
    let requiredToolIds: string[] | undefined;
    if (args.requiredTools !== undefined) {
      // Shared with Hub REST: refuses a blank name, dedupes, trims.
      const names = readRequiredToolNames(args.requiredTools);
      if (!names) return ok({ error: REQUIRED_TOOLS_SHAPE_MESSAGE });
      const resolved = await resolveRequiredToolNames({
        userId,
        names,
        workspaceId: skillWorkspaceId ?? null,
      });
      if ("error" in resolved) return ok({ error: resolved.error });
      requiredToolIds = resolved.ids;
    }
    // A box script (0356): the declaration is parsed by the router's one box
    // rule (`boxSkillMetadata`), which refuses a bad one in words.
    const executionMode = args.executionMode;
    if (executionMode === "box" && !skillCode) {
      return ok({ error: "A box skill is a script: send its code." });
    }
    const box = args.box;
    if (box && executionMode !== "box") {
      return ok({ error: "`box` needs executionMode: 'box'." });
    }
    // One name, one skill in a scope (ticket 01fc187c): a second create under
    // a name already here made `run_capability` by name ambiguous and left
    // the old skill running. A fix to an existing skill is an UPDATE.
    const twin = await sameNameSkill({
      userId,
      name: args.name.trim(),
      workspaceId: skillWorkspaceId,
    });
    if (twin) {
      return ok({
        error: `A skill named "${twin.name}" already exists here (id ${twin.id}${twin.slug ? `, slug ${twin.slug}` : ""}). To change it, call synap_update_skill with id "${twin.id}": it takes code, parameters, timeoutSeconds and requiredTools as well as body. A second skill with the same name would make run_capability by name ambiguous.`,
        existingSkillId: twin.id,
      });
    }
    const skillsCtx = await createHubProtocolCallerContext(
      userId,
      apiKeyScopes,
      skillWorkspaceId ?? null,
      undefined,
      sessionId,
      agentUserId ?? null
    );
    const skillsCaller = regularSkillsRouter.createCaller(skillsCtx as never);
    // GOVERNED (skillsRouter.create → checkPermissionOrPropose { skill, create }).
    // With agentUserId set, an agent create returns status:"proposed". Either
    // way the skill is born UNAPPROVED whenever an agent authored it — code
    // executes, and instruction PROSE lands in a future agent's system prompt,
    // so both are born draft and need an explicit owner approval before they
    // run or load. `kind` is deliberately NOT passed: the router derives it from
    // code presence, so passing it here would fork that derivation.
    const result = await skillsCaller.create({
      workspaceId: skillWorkspaceId,
      scope: skillWorkspaceId ? "workspace" : "pod",
      slug: skillSlug,
      ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
      name: args.name,
      description: args.description,
      body: skillBody,
      code: skillCode,
      parameters: args.parameters,
      ...(timeoutSeconds !== undefined ? { timeoutSeconds } : {}),
      ...(requiredToolIds?.length ? { requiredToolIds } : {}),
      ...(executionMode ? { executionMode } : {}),
      ...(executionMode === "box" ? { metadata: { box: box ?? {} } } : {}),
      agentUserId: agentUserId ?? undefined,
    });
    // Created but switched off, with a "turn this on?" request filed for the
    // person (a rule granted the create; no person reviewed it): say so in
    // words, never a bare `created` the agent reads as "it runs".
    if (result.status === "created" && result.turnOnRequest) {
      const { turnOnRequest, ...created } = result;
      const { turnOnRequestMessage } =
        await import("../../../services/capabilities/request-skill-turn-on.js");
      return ok({
        ...created,
        waitingFor: "person",
        ...(turnOnRequest.status === "proposed"
          ? {
              turnOnRequest: {
                proposalId: turnOnRequest.proposalId,
                reviewUrl: turnOnRequest.reviewUrl,
              },
            }
          : {}),
        message: turnOnRequestMessage(args.name.trim(), turnOnRequest),
      });
    }
    return ok(result);
  },
  synap_update_skill: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId, sessionId } =
      ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // Blank reads as not given (the schema takes "").
    const str = (v: string | undefined) => v?.trim() || undefined;
    const id = str(args.id);
    const slug = str(args.slug);
    if (!id && !slug) {
      return toolError(`Tool '${toolName}' needs the skill's slug or id.`);
    }
    // The id's uuid format is not in the schema: checked here.
    if (id && !isUuid(id)) {
      return toolError(`Tool '${toolName}': id must be a UUID — got '${id}'.`);
    }
    const patch: SkillUpdatePatch = {};
    for (const field of ["name", "description", "body", "code"] as const) {
      const value = args[field];
      if (value !== undefined) patch[field] = value;
    }
    if (args.category !== undefined) {
      const category = str(args.category);
      if (!category) {
        return toolError(
          `Tool '${toolName}': category must be a non-empty string (e.g. 'rule').`
        );
      }
      patch.category = category;
    }
    // Which agent types the skill reaches: a list of non-empty names, or null
    // for every agent (the column's meaning). The IS loader reads it.
    if (args.agentTypes !== undefined) {
      const types = args.agentTypes;
      // The schema takes "" names: a blank one is refused here.
      if (types !== null && !types.every((t) => t.trim() !== "")) {
        return toolError(
          `Tool '${toolName}': agentTypes must be a list of agent type names (e.g. ['coding-agent'] = every agent that connects and writes code), or null for every agent.`
        );
      }
      patch.agentTypes =
        types === null ? null : [...new Set(types.map((t) => t.trim()))];
    }
    if (args.parameters !== undefined) {
      patch.parameters = args.parameters;
    }
    // Same bound as `synap_create_skill` (1..300 s): the input holds it.
    if (args.timeoutSeconds !== undefined) {
      patch.timeoutSeconds = args.timeoutSeconds;
    }
    if (args.requiredTools !== undefined) {
      const names = readRequiredToolNames(args.requiredTools);
      if (!names) {
        return toolError(`Tool '${toolName}': ${REQUIRED_TOOLS_SHAPE_MESSAGE}`);
      }
      patch.requiredTools = names;
    }
    if (Object.keys(patch).length === 0) {
      return toolError(
        `Tool '${toolName}': nothing to change — pass body, description, name, category, agentTypes, code, parameters, timeoutSeconds and/or requiredTools.`
      );
    }
    // After the empty-patch check: a reason alone is not a change.
    const skillReasoning = readReasoning(args);
    if (skillReasoning) patch.reasoning = skillReasoning;
    const callerCtx = await createHubProtocolCallerContext(
      userId,
      apiKeyScopes,
      null,
      undefined,
      sessionId,
      agentUserId ?? null
    );
    // GOVERNED: the ONE skill-update door (skills.update) — gate, owner floor,
    // and an agent's edit of what an approved skill says, runs or reaches stays
    // proposed while the approved version keeps serving.
    const result = await updateSkillGoverned({
      callerCtx,
      userId,
      agentUserId,
      ref: id ? { id } : { slug },
      patch,
    });
    if (result.status === "not_found") {
      return toolError(
        `Tool '${toolName}': no skill you can edit matches ${id ? `id ${id}` : `slug '${slug}'`}.` +
          (result.didYouMean?.length
            ? ` Did you mean ${result.didYouMean.map((d) => `'${d}'`).join(" or ")}? Pass the full slug.`
            : "")
      );
    }
    if (result.status === "invalid") {
      return toolError(`Tool '${toolName}': ${result.message}`);
    }
    return ok(result);
  },
} satisfies McpHandlerMap;
