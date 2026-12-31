/**
 * MCP tool handlers — workspace domain.
 *
 * Split out of `adapter.ts`'s single switch (router-decomposition Wave 7).
 * Each export is a `Partial<Record<toolName, handler>>` merged into the
 * combined dispatch map in `adapter.ts`. Behavior is byte-identical to the
 * original `case` blocks — only the wrapping (switch case → object entry,
 * captured locals → `ctx` fields) changed.
 */

import {
  readHostedOn,
  type HostedOn,
} from "../../../services/projects/hosted-on.js";
import {
  db,
  workspaces,
  projects,
  inArray,
  and,
  isNull,
  drizzleSql,
  entities,
  listableEntityWhere,
} from "@synap/database";
import { entityReadVisibleWhere } from "../../../access/entity-read-floor.js";
import { TRPCError } from "@trpc/server";
import type { NearTwinPosture } from "@synap-core/types/profiles/ai-posture";
import { listProjectsUsingWorkspaces } from "../../../utils/project-workspace.js";
import { setProjectWorkspaceMembershipGoverned } from "../../../services/projects/project-workspace-membership.js";
import { projectToSuitePackageDefinition } from "../../../services/project-to-suite-package-definition.js";
import { summarizePackageContents } from "../../../services/package-contents-summary.js";
import { updateSpaceBriefGoverned } from "../../../services/space-brief-door.js";
import { ownerPrivateVisibleWhere } from "../../../utils/user-visible-where.js";
import { getUserMemberWorkspaceIds } from "../../hub-protocol/rest/_shared.js";
import { spacesWithinRequestGrant } from "../../../utils/grant-spaces.js";
import {
  setAgentFocusWorkspace,
  setAgentFocusProject,
  focusScopeReply,
} from "../../../services/agent-identity-service.js";
import { workspacesRouter } from "../../workspaces.js";
import { changeKindScope } from "../../../services/profiles/change-kind-scope.js";
import { matchFocusTarget, isClearFocusArg } from "./focus-target-match.js";
import { projectsRouter } from "../../projects.js";
import { createHubProtocolCallerContext } from "../../hub-protocol/utils.js";
import { requestWorkspaceJoin } from "../../../utils/permission-check.js";
import { fullUuidError, toolError } from "../tool-errors.js";
import {
  archiveWorkspaceDoor,
  fileIntoProjectDoor,
  grantProfileAccessDoor,
  moveObjectsDoor,
  shareWithSpaceDoor,
  moveEntitiesDoor,
  renameWorkspaceDoor,
  setStartPageDoor,
  setExtensionDoor,
  setHealthIgnoreDoor,
  type WorkspaceOpsActor,
} from "../../../services/workspace-ops-doors.js";
import {
  ok,
  withNextSurface,
  NEXT_SURFACE,
  requireScope,
  readReasoning,
  rejectMissingWriteWorkspace,
  pageSlice,
  LIST_PAGE_DEFAULT,
  LIST_PAGE_MAX,
  type McpToolContext,
  type McpHandlerMap,
} from "./shared.js";

export const workspaceHandlers = {
  synap_orient: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, caller, agentUserId } = ctx;
    requireScope(apiKeyScopes, "mcp.read", toolName);
    // The narrow read a worker polls (every 30 s): the sessions handed to this
    // agent, nothing else. The whole briefing is far over the reply cap
    // (`reply-cap.ts`), and a capped reply cannot carry the block a machine
    // needs whole. The SAME read the briefing's `startHere.handedToYou` makes.
    if (args.only === "handedToYou") {
      if (!agentUserId) {
        return ok({
          error:
            "only:'handedToYou' needs an agent key: work is handed to an agent, and this key is not one.",
        });
      }
      const { readHandedToYou } =
        await import("../../../services/discover/start-here.js");
      return ok({ handedToYou: await readHandedToYou(userId, agentUserId) });
    }
    const { discover } = await import("../../../services/discover/discover.js");
    // The brand card of the project in focus (orient's projectId, else the
    // session's project, else the agent's project focus): read beside the
    // briefing, so it adds no wait; absent when there is no project or the
    // project has no brand of its own.
    const { readOrientBrand } =
      await import("../../../services/brand/brand-card.js");
    const brandRead = readOrientBrand({
      userId,
      projectId: args.projectId ?? null,
      sessionId: ctx.sessionId ?? null,
      agentUserId: agentUserId ?? null,
    });
    const { statusOfIncludeInput, statusOfInput } =
      await import("../../../services/status/status-read.js");
    // More than 10 ids, or a part `statusOf` does not know, is refused (a
    // ZodError, flattened by the error door), never cut silently.
    const statusOf = statusOfInput.parse(args.statusOf);
    const statusOfInclude = statusOfIncludeInput.parse(args.include);
    const result = await discover({
      caller,
      userId,
      agentUserId: agentUserId ?? null,
      authScopes: apiKeyScopes,
      detail: args.detail ?? "light",
      scope: args.scope,
      workspaceId: args.workspaceId,
      projectId: args.projectId,
      statusOf,
      ...(statusOfInclude?.length ? { statusOfInclude } : {}),
      explain: args.explain === true,
    });
    // AI availability (W3): what the person must do about AI, so an agent
    // points them at it instead of retrying, paying or filing a card. A read
    // that failed says so, never "available".
    const { readAiAvailabilityFor } =
      await import("../../../services/ai-availability/read.js");
    const { aiAvailabilityForAgents } =
      await import("../../../services/ai-availability/for-agents.js");
    const aiAvailability = await readAiAvailabilityFor(userId).then(
      (view) => aiAvailabilityForAgents(view),
      () => ({ status: "unavailable" as const })
    );
    const brand = await brandRead;
    return ok({ ...result, ...(brand ? { brand } : {}), aiAvailability });
  },
  synap_set_workspace_focus: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId, caller } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    if (!agentUserId) {
      return ok({
        error:
          "No agent identity on this key — workspace focus is per-agent and this call isn't authenticated as one.",
      });
    }
    const raw = args.workspace?.trim() ?? "";
    if (raw === "" || /^(none|clear|null)$/i.test(raw)) {
      const scope = await setAgentFocusWorkspace(agentUserId, null);
      return ok({
        status: "cleared",
        ...focusScopeReply(scope),
        message:
          "Workspace focus cleared — writes will resolve their own placement again.",
      });
    }

    // The user's own workspaces are the only valid targets (mirrors the
    // membership-only fallback the rest of the MCP adapter uses).
    // A key's grant is a fence: a space it does not name is not its own to
    // focus (its brief is read below), and is answered as one that is absent.
    const allMemberIds = await getUserMemberWorkspaceIds(userId);
    const memberIds = spacesWithinRequestGrant(allMemberIds);
    if (memberIds.length === 0) {
      // Say which: a fresh pod, or a key whose grant names none of them.
      return ok({
        error:
          allMemberIds.length === 0
            ? "You have no workspaces to focus on yet."
            : "This key's grant names no space you can focus on.",
      });
    }
    const memberRows = await db
      .select({ id: workspaces.id, name: workspaces.name })
      .from(workspaces)
      .where(inArray(workspaces.id, memberIds));

    // 1) exact id match among accessible workspaces
    let resolved = memberRows.find((w) => w.id === raw);
    // 2) exact case-insensitive name match — AMBIGUITY-CHECKED, like step 3.
    //
    // This used to be `.find()`, which returns the FIRST match and silently
    // discards the rest. Workspace names are NOT unique: the live pod carries
    // two "Foundation" and two "CRM". So "focus the Foundation workspace"
    // silently pinned whichever row came back first and reported success, and
    // every subsequent unqualified write landed in a workspace the caller did
    // not choose. Verified live before the fix.
    //
    // The ambiguity guard existed only on the SUBSTRING branch below, so an
    // EXACT duplicate never reached it. The test that covers this
    // (`__tests__/workspace-focus.test.ts`) used "CRM Sales"/"CRM Support"
    // queried as "CRM" — substring ambiguity — and never two identical names.
    //
    // `build.ts:518` states the house rule this now follows: "Multi-match
    // returns candidates … never a silent pick."
    if (!resolved) {
      const exactMatches = memberRows.filter(
        (w) => w.name.toLowerCase() === raw.toLowerCase()
      );
      if (exactMatches.length === 1) {
        resolved = exactMatches[0];
      } else if (exactMatches.length > 1) {
        return ok({
          error: `"${raw}" is the name of ${exactMatches.length} workspaces — pass the id.`,
          candidates: exactMatches.map((w) => ({ id: w.id, name: w.name })),
        });
      }
    }
    // 3) unique case-insensitive substring match
    if (!resolved) {
      const substringMatches = memberRows.filter((w) =>
        w.name.toLowerCase().includes(raw.toLowerCase())
      );
      if (substringMatches.length === 1) {
        resolved = substringMatches[0];
      } else if (substringMatches.length > 1) {
        return ok({
          error: `"${raw}" matches ${substringMatches.length} workspaces — be more specific or pass the id.`,
          candidates: substringMatches.map((w) => ({
            id: w.id,
            name: w.name,
          })),
        });
      }
    }
    if (!resolved) {
      return ok({
        error: `No workspace named "${raw}" among your workspaces.`,
        candidates: memberRows.map((w) => ({ id: w.id, name: w.name })),
      });
    }

    const scope = await setAgentFocusWorkspace(agentUserId, resolved.id);
    // The space brief: pinning a space is the moment to learn what it is for
    // and which KINDS live there. Without it the reply said only "Focused on
    // Brand Library", and the agent went on to file brand assets as generic
    // `file` entities (2026-09-28). The ONE builder orient also serves.
    const { buildSpaceBrief } =
      await import("../../../services/discover/space-brief.js");
    const brief = await buildSpaceBrief({
      caller,
      userId,
      scopes: apiKeyScopes,
      workspaceId: resolved.id,
    });
    return ok({
      status: "focused",
      ...focusScopeReply(scope),
      workspaceId: resolved.id,
      workspaceName: resolved.name,
      message: `Focused on ${resolved.name} — new writes will land there until you clear it.`,
      brief,
    });
  },
  /**
   * synap_set_project_focus — the PROJECT DECLARATION channel.
   *
   * WHY THIS IS A DECLARATION AND NOT AN INFERENCE. `belongs_to_project` is a
   * whitelisted `EXPOSURE_RELATION_TYPE`, OR'd into the access floor, so filing
   * something into a project GRANTS ACCESS to it across workspaces. That is why
   * `resolveProjectPlacement` has NO AI rung and why it abstains rather than
   * defaulting. This tool does not soften that: a focus is only ever set by an
   * EXPLICIT call naming a project, which is rung-1-shaped intent arriving by a
   * sticky route. Nothing here — and nothing downstream of here — may infer a
   * project from content, titles, embeddings or similarity.
   *
   * WHY THE EXISTENCE CHECK IS AT SET TIME. `relations.target_entity_id` has no
   * FK to `projects`, so a focus pinned to a project that does not exist (or is
   * invisible to the caller) would later stamp a GHOST membership edge that the
   * project lens never resolves — "a SILENT DROP reported as `✓ stored`"
   * (`routers/capture.ts:2260-2273`). We therefore resolve the target out of the
   * caller's OWN visible project rows, loaded with the SAME pod-wide-owner /
   * workspace-member predicate `projects.ts` and the capture door already use.
   * A bare id that is not in that set is `not_found`, never trusted.
   *
   * Ambiguity is reported, never guessed — see `focus-target-match.ts`.
   */
  synap_set_project_focus: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    if (!agentUserId) {
      return ok({
        error:
          "No agent identity on this key — project focus is per-agent and this call isn't authenticated as one.",
      });
    }
    const raw = args.project?.trim() ?? "";
    if (isClearFocusArg(raw)) {
      const scope = await setAgentFocusProject(agentUserId, null);
      return ok({
        status: "cleared",
        ...focusScopeReply(scope),
        message:
          "Project focus cleared — writes stop declaring a project (placement abstains again).",
      });
    }

    // The caller's VISIBLE projects — the existence + visibility verification.
    // Same predicate as `projects.list` / `loadVisibleProject` / the capture
    // door: pod-wide projects (NULL workspace) only for their owner, and
    // workspace-scoped projects for workspace members. Never a new floor.
    const visibleProjects = await db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(
        ownerPrivateVisibleWhere(projects.workspaceId, projects.userId, userId)!
      );
    if (visibleProjects.length === 0) {
      return ok({ error: "You have no projects to focus on yet." });
    }

    const match = matchFocusTarget(raw, visibleProjects);
    if (match.kind === "ambiguous") {
      return ok({
        error:
          match.matchedBy === "name"
            ? `"${raw}" is the name of ${match.candidates.length} projects — pass the id.`
            : `"${raw}" matches ${match.candidates.length} projects — be more specific or pass the id.`,
        candidates: match.candidates,
      });
    }
    if (match.kind === "not_found") {
      return ok({
        error: `No project named "${raw}" among the projects you can see.`,
        candidates: visibleProjects,
      });
    }

    const scope = await setAgentFocusProject(agentUserId, match.target.id);
    return ok({
      status: "focused",
      ...focusScopeReply(scope),
      projectId: match.target.id,
      projectName: match.target.name,
      message: `Focused on project ${match.target.name} — writes that don't pin their own project will declare it until you clear it.`,
    });
  },
  synap_create_workspace: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const { name } = args;
    // The input takes "": a blank name is refused here.
    if (name.trim() === "") {
      return ok({ error: "name is required" });
    }
    const definition = (args.definition ?? {}) as object;
    // Template identity (0308): a catalog definition's `_meta.slug` IS its
    // identity — installed once per pod, reused on a re-run.
    const meta = (
      definition as { _meta?: { slug?: unknown; version?: unknown } }
    )._meta;
    const metaSlug = meta?.slug;
    // The pod never trusts a caller's version LABEL (incident 2026-10-06, the
    // rule /packages/apply applies): asking for a stamp gets the version of
    // the definition actually sent.
    const metaVersion =
      typeof meta?.version === "string"
        ? (
            await import("../../../services/applied-package-version.js")
          ).appliedPackageVersion(definition as Record<string, unknown>)
        : undefined;
    const packageSlug =
      typeof metaSlug === "string" && metaSlug.trim()
        ? metaSlug.trim()
        : undefined;
    const idempotencyKey = args.proposalId ?? packageSlug;
    // One space per domain — BEFORE governance: a second space of a domain is
    // refused (typed `exists`) for every caller.
    const { checkOneSpacePerDomain } =
      await import("../../../services/workspace-creation-service.js");
    const domainVerdict = await checkOneSpacePerDomain({
      userId,
      packageSlug,
      idempotencyKey,
      workspaceName: name,
    });
    if (domainVerdict.action === "refuse") return ok(domainVerdict.reply);
    // A space with a project's name: an agent's waits for the person, who
    // reads why. A template keeps its own name.
    const { spaceDoublesProject, placeDoubleReply } =
      await import("../../../services/projects/place-double.js");
    const doubles = packageSlug
      ? null
      : await spaceDoublesProject(db, { userId, name });
    const { checkPermissionOrPropose, proposedMessageFor } =
      await import("../../../utils/permission-check.js");
    const perm = await checkPermissionOrPropose({
      userId,
      agentUserId: agentUserId ?? undefined,
      subjectType: "workspace",
      action: "create",
      source: "api",
      ...(agentUserId && doubles ? { forcePropose: true } : {}),
      ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
      data: {
        name,
        definition,
        contents: summarizePackageContents(definition),
        workspaceName: name,
        proposalId: idempotencyKey,
        ...(packageSlug ? { packageSlug, templateId: packageSlug } : {}),
        ...(metaVersion ? { packageVersion: metaVersion } : {}),
        createdBy: "provisioning",
        source: "mcp.synap_create_workspace",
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
          "Workspace creation proposed for review (workspace invent is governed) — it materializes on approval."
        ),
        ...placeDoubleReply(doubles),
        proposalId: perm.proposalId,
        summary: perm.summary,
        reviewPath: perm.reviewPath,
        reviewUrl: perm.reviewUrl,
        ...(perm.deduped ? { deduped: true } : {}),
      });
    }
    // Granted (operator authority) → the ONE template apply, the same one the
    // approve executor runs (founder decision 1, 2026-10-13): layer 1, layer 2,
    // then the stamp — only on convergence. A layer-2 failure is recorded on
    // the space and reported, never thrown: the space is usable.
    const { applyTemplate } =
      await import("../../../services/template-apply/index.js");
    // Layer-1 refusals (identity held, dependency graph, compose base) throw,
    // as they always did from this door.
    const applied = await applyTemplate({
      definition: definition as Parameters<
        typeof applyTemplate
      >[0]["definition"],
      actor: {
        userId,
        agentUserId: agentUserId ?? undefined,
        scopes: apiKeyScopes,
      },
      source: "mcp.synap_create_workspace",
      identity: {
        ...(packageSlug ? { packageSlug, templateId: packageSlug } : {}),
        packageVersion: metaVersion,
        proposalId: idempotencyKey,
        workspaceName: name,
        createdBy: "provisioning",
      },
    });
    const materializeStatus = applied.materializeStatus;
    return ok({
      // The outcome, never the branch: an idempotent re-hit is "reused".
      status: materializeStatus,
      workspaceId: applied.workspaceId,
      materializeStatus,
      created: materializeStatus === "created",
      ...placeDoubleReply(doubles),
      ...(applied.layer2.status === "failed"
        ? {
            layer2: {
              status: "failed",
              message: (
                await import("../../../services/template-health.js")
              ).layerTwoFailedSentence(packageSlug),
            },
          }
        : {}),
      ...(applied.warning ? { templateApplyWarning: applied.warning } : {}),
      ...(applied.guidesOff ? { guidesOff: applied.guidesOff } : {}),
    });
  },
  synap_declare_workspace_source: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const { workspaceId } = args;
    // The input takes "": a blank id is refused here.
    if (workspaceId.trim() === "") {
      return ok({ error: "workspaceId is required" });
    }
    const { WorkspaceSourceEdgeInputSchema, mergeWorkspaceSourceEdges } =
      await import("../../../services/workspace-edge-service.js");
    const parsed = WorkspaceSourceEdgeInputSchema.safeParse({
      sourceRoles: args.sourceRoles,
      defaultSources: args.defaultSources,
    });
    if (!parsed.success) {
      return ok({
        error: "Invalid edge fields",
        details: parsed.error.issues,
      });
    }
    if (!parsed.data.sourceRoles && !parsed.data.defaultSources) {
      return ok({
        error: "Provide at least one of: sourceRoles, defaultSources",
      });
    }
    // GOVERNED write (Enterprise-OS Wave 0): declaring a data edge rewires
    // pod-wide cross-workspace read routing, so it goes through the review
    // membrane, not immediate apply. `checkPermissionOrPropose` runs the
    // canonical RBAC floor (action `declare_source` → "write" permission =
    // the same editor+ floor `assertWorkspaceWrite` enforced) and then the
    // agent-governance ladder: an agent-remapped key routes to a PROPOSAL
    // (declare_source is not auto-approved), while a plain operator (no
    // agentUserId, source "api") is the authority and is GRANTED. On grant we
    // apply immediately via `mergeWorkspaceSourceEdges` (byte-identical to the
    // pre-governance path); the proposed branch returns the proposal and does
    // NOT apply — the `workspace/declare_source` executor materializes it on
    // approval.
    const { checkPermissionOrPropose, proposedMessageFor } =
      await import("../../../utils/permission-check.js");
    const perm = await checkPermissionOrPropose({
      userId,
      agentUserId: agentUserId ?? undefined,
      workspaceId,
      subjectType: "workspace",
      action: "declare_source",
      source: "api",
      ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
      data: {
        sourceRoles: parsed.data.sourceRoles,
        defaultSources: parsed.data.defaultSources,
      },
    });
    if ("denied" in perm && perm.denied) {
      return ok({ error: perm.reason });
    }
    if ("proposalId" in perm) {
      return ok({
        status: "proposed",
        message: proposedMessageFor(
          perm.proposalType,
          "Workspace edge declaration proposed for review (rewiring cross-workspace reads is governed) — it applies on approval."
        ),
        proposalId: perm.proposalId,
        summary: perm.summary,
        reviewPath: perm.reviewPath,
        reviewUrl: perm.reviewUrl,
        workspaceId,
        ...(perm.deduped ? { deduped: true } : {}),
      });
    }
    // Granted (operator authority) → apply immediately. Attribute on the same
    // acting identity (agent when remapped, else operator).
    const actingUserId = agentUserId ?? userId;
    const result = await mergeWorkspaceSourceEdges(
      workspaceId,
      parsed.data,
      actingUserId
    );
    return ok({ status: "updated", workspaceId, ...result });
  },
  synap_create_project: async (ctx) => {
    const {
      toolName,
      args,
      userId,
      apiKeyScopes,
      agentUserId,
      sessionId,
      requestedWorkspaceId,
    } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // The input takes "": a blank name is refused here.
    if (args.name.trim() === "") {
      return ok({ error: "name is required" });
    }
    // WRITE: confined/explicit lens or advisory focus only — never membership[0].
    const projectWsId = requestedWorkspaceId;
    if (!projectWsId) {
      return rejectMissingWriteWorkspace(userId);
    }
    const projectCtx = await createHubProtocolCallerContext(
      userId,
      apiKeyScopes,
      projectWsId,
      undefined,
      sessionId,
      agentUserId
    );
    const projectCaller = projectsRouter.createCaller(projectCtx);
    const result = await projectCaller.create({
      name: args.name,
      description: args.description,
      ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
      // Provenance: this create came through the MCP door.
      door: "mcp",
      // Gravity evidence: below the pod's evidence count the tRPC create
      // files an agent's project for review, marked (projectCtx carries the
      // agent identity).
      evidenceEntityIds: args.evidenceEntityIds,
      // The place's look and parts — validated by the tRPC create's schema.
      colorSlot: args.colorSlot,
      icon: args.icon,
      usedWorkspaceIds: args.usedWorkspaceIds,
      parentProjectId: args.parentProjectId,
    });
    return ok(withNextSurface(result, NEXT_SURFACE.createProject));
  },
  synap_get_project: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes } = ctx;
    requireScope(apiKeyScopes, "mcp.read", toolName);
    const { projectId } = args;
    // The input takes "": an empty id is refused here.
    if (!projectId) return ok({ error: "projectId is required" });
    const projectCtx = await createHubProtocolCallerContext(
      userId,
      apiKeyScopes,
      null,
      undefined,
      undefined,
      undefined
    );
    const projectCaller = projectsRouter.createCaller(projectCtx);
    try {
      // An agent asks where the project stands: always with its pillars.
      const result = await projectCaller.get({
        id: projectId,
        include: ["pillars"],
      });
      return ok(result);
    } catch (err) {
      return ok({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },
  /**
   * Lean on purpose: an agent lists projects to PICK one, so each row is the
   * handful of fields it needs to choose and act (id, name, status, phase,
   * the workspaces it runs through, its subject) — not the raw row with its
   * settings blob, nor the deprecated `projects` duplicate of `items`.
   * `synap_get_project` is the full read.
   */
  synap_list_projects: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes } = ctx;
    requireScope(apiKeyScopes, "mcp.read", toolName);
    const projectCtx = await createHubProtocolCallerContext(
      userId,
      apiKeyScopes,
      null,
      undefined,
      undefined,
      undefined
    );
    const projectCaller = projectsRouter.createCaller(projectCtx);
    try {
      const result = await projectCaller.list({
        status: args.status,
        limit: args.limit,
        offset: args.offset,
      });
      return ok({
        items: result.items.map((p) => ({
          id: p.id,
          name: p.name,
          description: p.description,
          status: p.status,
          phase: p.phase,
          phaseCategory: p.phaseCategory,
          targetDate: p.targetDate,
          // 0347: a sample (demo) project — its records leave every listing.
          sample: p.sample,
          // The link to the project that lives in another pod (a team pod), or
          // null: an AI in this pod learns here where the project is worked.
          hostedOn: readHostedOn(p.metadata),
          homeWorkspaceId: p.workspaceId,
          usedWorkspaceIds: p.usedWorkspaceIds,
          parent: p.parent,
          children: p.children,
          subject: p.subject
            ? {
                entityId: p.subject.entityId,
                name: p.subject.entityName,
                kind: p.subject.profileSlug,
              }
            : null,
        })),
        pagination: result.pagination,
      });
    } catch (err) {
      return ok({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },
  /**
   * Lean on purpose, like `synap_list_projects`: identity, the caller's role,
   * how much lives there, and which projects run through it. The tRPC list's
   * settings projection (layouts, bento ids, renderer maps) is withheld — it
   * is UI state, and it is what made a workspace list too large to reason over.
   */
  synap_list_workspaces: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes } = ctx;
    requireScope(apiKeyScopes, "mcp.read", toolName);
    const wsCtx = await createHubProtocolCallerContext(
      userId,
      apiKeyScopes,
      null,
      undefined,
      undefined,
      undefined
    );
    const workspacesCaller = workspacesRouter.createCaller(wsCtx);
    try {
      // Each row carries a space's description and counts: a key's grant
      // names which spaces it lists (no grant, or an unpinned one: all).
      const listed = await workspacesCaller.list({
        includeArchived: args.includeArchived === true,
        appId: args.appId,
      });
      const granted = new Set(
        spacesWithinRequestGrant(listed.map((w) => w.id))
      );
      const rows = listed.filter((w) => granted.has(w.id));
      const { page: pageRows, paging } = pageSlice(
        rows,
        args,
        LIST_PAGE_DEFAULT,
        LIST_PAGE_MAX
      );
      const ids = pageRows.map((w) => w.id);
      const [usedBy, counts] = await Promise.all([
        listProjectsUsingWorkspaces(db, ids, userId),
        ids.length
          ? db
              .select({
                workspaceId: entities.workspaceId,
                count: drizzleSql<number>`cast(count(*) as integer)`,
              })
              .from(entities)
              .where(
                and(
                  inArray(entities.workspaceId, ids),
                  isNull(entities.deletedAt),
                  // THE listing rule: probe and demo rows are not counted.
                  listableEntityWhere(),
                  entityReadVisibleWhere(userId)
                )
              )
              .groupBy(entities.workspaceId)
          : Promise.resolve([]),
      ]);
      const countById = new Map(counts.map((r) => [r.workspaceId, r.count]));
      return ok({
        count: rows.length,
        ...paging,
        workspaces: pageRows.map((w) => ({
          id: w.id,
          name: w.name,
          description: w.description,
          workspaceType: w.workspaceType,
          role: w.role,
          accessKind: w.accessKind,
          archived: w.archivedAt != null,
          entityCount: countById.get(w.id) ?? 0,
          usedByProjectIds: usedBy.get(w.id) ?? [],
        })),
      });
    } catch (err) {
      return ok({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },
  synap_update_project: async (ctx) => {
    const {
      toolName,
      args,
      userId,
      apiKeyScopes,
      agentUserId,
      sessionId,
      requestedWorkspaceId,
    } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const { projectId } = args;
    // The input takes "": an empty id is refused here.
    if (!projectId) return ok({ error: "projectId is required" });
    // podProcedure update — home workspace may be null. Prefer focus, else null.
    const projectCtx = await createHubProtocolCallerContext(
      userId,
      apiKeyScopes,
      requestedWorkspaceId ?? null,
      undefined,
      sessionId,
      agentUserId
    );
    const projectCaller = projectsRouter.createCaller(projectCtx);
    const result = await projectCaller.update({
      id: projectId,
      name: args.name,
      description: args.description,
      status: args.status,
      // Two-state: omitted = untouched, explicit null = clear.
      phase: args.phase,
      // The tRPC input coerces the date string (`z.coerce.date()`).
      targetDate: args.targetDate as unknown as Date | null | undefined,
      // 0347: sample (demo) data — governed with the rest of the patch.
      sample: args.sample,
      // D6: governed home change (target write-checked in projects.update).
      homeWorkspaceId: args.homeWorkspaceId,
      // The project's main goal (0423): a goal id, or null to clear.
      mainGoalId: args.mainGoalId,
      // The project it sits inside: an id, or null to clear.
      parentProjectId: args.parentProjectId,
      // The link to the project in another pod (`metadata.hostedOn`): null
      // removes it, omitted leaves it.
      // Loose on the wire (a lean tool definition); the router's schema is the
      // strict door and refuses a malformed link.
      hostedOn: args.hostedOn as HostedOn | null | undefined,
      ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
    });
    return ok(result);
  },
  // An agent works where its person is a member: answers that membership.
  synap_request_workspace_access: async (ctx) => {
    const { toolName, userId, agentUserId, apiKeyScopes } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // The confined value: a bound service key cannot name another space.
    const workspaceId = ctx.confinedWorkspaceId ?? "";
    const badId = fullUuidError(toolName, "workspaceId", workspaceId);
    if (badId) return badId;
    return ok(await requestWorkspaceJoin({ userId, agentUserId, workspaceId }));
  },
  synap_project_use_workspace: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId, sessionId } =
      ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const { projectId, workspaceId } = args;
    // The input takes "": an empty id is refused here.
    if (!projectId || !workspaceId) {
      return ok({ error: "projectId and workspaceId are required" });
    }
    // `remove: true` — the inverse door, governed as a link DELETE (a
    // DESTRUCTIVE verb: an agent's removal always proposes). Approval replays
    // it through `executors/link.ts` → `unlinkProjectFromWorkspace`.
    const remove = args.remove === true;
    const purpose = args.purpose;
    // THE governed `uses` writer (`services/projects/
    // project-workspace-membership.ts`), shared with tRPC
    // `projects.setWorkspaceMembership` and `projects.create`: the project
    // floor, the workspace endpoint floor (with the archived-space removal
    // relaxation), the gate at pod scope, the one edge door, the undo stamp.
    try {
      const outcome = await setProjectWorkspaceMembershipGoverned({
        userId,
        agentUserId,
        sessionId: sessionId ?? null,
        projectId,
        workspaceId,
        member: !remove,
        ...(purpose !== undefined ? { purpose } : {}),
        reasoning:
          readReasoning(args) ??
          (remove
            ? "Project no longer uses workspace via MCP synap_project_use_workspace"
            : "Project uses workspace (INDEX, not ACL) via MCP synap_project_use_workspace"),
        door: "synap_project_use_workspace",
      });
      if (outcome.status === "proposed") {
        return ok({
          status: "proposed",
          proposalId: outcome.proposalId,
          reviewUrl: outcome.reviewUrl,
          ...(outcome.goalsStopAdvancing
            ? { goalsStopAdvancing: outcome.goalsStopAdvancing }
            : {}),
        });
      }
      if (outcome.effect === "unlinked") {
        return ok({
          status: "unlinked",
          projectId,
          workspaceId,
          removed: outcome.rows,
          goalsStoppedAdvancing: outcome.goalsStoppedAdvancing,
        });
      }
      return ok({ status: "linked", projectId, workspaceId });
    } catch (err) {
      if (err instanceof TRPCError) return ok({ error: err.message });
      throw err;
    }
  },
  // ── Governed workspace operations (R8a) — thin: `workspace-ops-doors.ts`
  // forwards to the governed tRPC procedures; nothing is re-checked here.
  synap_archive_workspace: async (ctx) => {
    const { toolName, args, apiKeyScopes } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const { workspaceId } = args;
    // The input takes "": an empty id is refused here.
    if (!workspaceId) {
      return ok({ error: "workspaceId is required" });
    }
    return ok(
      await archiveWorkspaceDoor(opsActor(ctx), {
        workspaceId,
        restore: args.restore === true,
        reasoning: readReasoning(args),
      })
    );
  },
  synap_retire_workspace: async (ctx) => {
    const { toolName, args, apiKeyScopes } = ctx;
    requireScope(
      apiKeyScopes,
      args.dryRun === true ? "mcp.read" : "mcp.write",
      toolName
    );
    const { workspaceId } = args;
    // The input takes "": an empty id is refused here.
    if (!workspaceId) {
      return ok({ error: "workspaceId is required" });
    }
    const { retireIntoGoverned } =
      await import("../../../services/workspace-retire-into.js");
    const result = await retireIntoGoverned({
      workspaceId,
      userId: ctx.userId,
      agentUserId: ctx.agentUserId ?? null,
      dryRun: args.dryRun === true,
      reasoning: readReasoning(args),
    });
    return ok(
      result.status === "refused"
        ? { ...result, error: result.message }
        : result
    );
  },
  synap_update_workspace: async (ctx) => {
    const { toolName, args, apiKeyScopes } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const { workspaceId } = args;
    // The input takes "": an empty id is refused here.
    if (!workspaceId) {
      return ok({ error: "workspaceId is required" });
    }
    const { name, description, extension } = args;
    const renames = name !== undefined || description !== undefined;
    // Cross-field: a rename, or one extension's switch, never both.
    if (extension) {
      if (renames)
        return ok({
          error: "Send extension alone, not with name or description",
        });
      return ok(
        await setExtensionDoor(opsActor(ctx), {
          workspaceId,
          slug: extension.slug,
          on: extension.on,
          reasoning: readReasoning(args),
        })
      );
    }
    if (!renames) {
      return ok({ error: "Provide name and/or description, or extension" });
    }
    return ok(
      await renameWorkspaceDoor(opsActor(ctx), {
        workspaceId,
        name,
        description,
      })
    );
  },
  /**
   * Set what a space, a project or a goal opens on, its Home: a view (`viewId`), a
   * document (`documentId`: a markdown or HTML page), a stored cell
   * (`cellKey`, a space only), a website (`url`, optionally a pod app's
   * `podAppClientId`, a space only), or `clear` for none. A space: one door,
   * `workspacesRouter.setPrimarySurface` (the browser's tRPC route), which
   * checks the surface opens in the space before its gate. A project or a goal:
   * `setProjectHome`, the surface door's own attach in the `detail` slot.
   */
  synap_set_start_page: async (ctx) => {
    const { toolName, args, apiKeyScopes } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // The inputs take "" and blanks: a blank value counts as not given.
    const str = (v: string | undefined) => v?.trim() || undefined;
    const workspaceId = str(args.workspaceId);
    const projectId = str(args.projectId);
    const trackId = str(args.trackId);
    const owners = [workspaceId, projectId, trackId].filter(Boolean).length;
    if (owners !== 1) {
      return ok({
        error:
          owners > 1
            ? "Name the space (workspaceId), the project (projectId) or the goal (trackId), not both."
            : "workspaceId or projectId or trackId is required: the space, the project or the goal that opens on this page.",
      });
    }
    const viewId = str(args.viewId);
    const documentId = str(args.documentId);
    const cellKey = str(args.cellKey);
    const url = str(args.url);
    const clear = args.clear === true;
    const chosen = [
      viewId,
      documentId,
      cellKey,
      url,
      clear || undefined,
    ].filter(Boolean).length;
    if (chosen !== 1) {
      return ok({
        error:
          "Name exactly one start page: viewId (a bento, board or whiteboard), documentId (a markdown or HTML document), cellKey (a cell from synap_list_cells), url (a website, with podAppClientId when it is a pod app), or clear: true (no Home).",
      });
    }
    const title = str(args.title);
    const podAppClientId = str(args.podAppClientId);
    if (podAppClientId && !url) {
      return ok({
        error: "podAppClientId goes with url: the site it signs in to.",
      });
    }
    if (projectId || trackId) {
      if (cellKey || url) {
        return ok({
          error: `A ${trackId ? "goal" : "project"}'s Home is a view (viewId), a document (documentId) or none (clear). For a cell use synap_promote_cell_to_renderer with target {kind: '${trackId ? "track" : "home"}'}; a website is a space's start page (workspaceId).`,
        });
      }
      const owner = trackId ? { trackId } : { projectId: projectId! };
      const { setProjectHome } =
        await import("../../../services/surfaces/project-home.js");
      const outcome = await setProjectHome(
        {
          userId: ctx.userId,
          agentUserId: ctx.agentUserId ?? null,
          sessionId: ctx.sessionId ?? null,
          ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
          door: toolName,
        },
        {
          ...owner,
          keyWorkspaceId: ctx.keyWorkspaceId ?? null,
          choice: viewId
            ? { kind: "view", viewId, ...(title ? { title } : {}) }
            : documentId
              ? { kind: "document", documentId, ...(title ? { title } : {}) }
              : null,
        }
      );
      if (outcome.status === "refused") {
        return toolError(`Tool '${toolName}': ${outcome.error}`);
      }
      if (outcome.status === "denied") {
        return toolError(`Tool '${toolName}': ${outcome.reason}`);
      }
      return ok({ ...outcome, ...owner });
    }
    const primarySurface = clear
      ? null
      : viewId
        ? { kind: "view" as const, viewId, ...(title ? { title } : {}) }
        : documentId
          ? {
              kind: "document" as const,
              documentId,
              ...(title ? { title } : {}),
            }
          : cellKey
            ? { kind: "cell" as const, cellKey, ...(title ? { title } : {}) }
            : {
                kind: "url" as const,
                url: url!,
                ...(title ? { title } : {}),
                ...(podAppClientId
                  ? { podApp: { clientId: podAppClientId } }
                  : {}),
              };
    return ok(
      await setStartPageDoor(opsActor(ctx), {
        workspaceId: workspaceId!,
        primarySurface,
        reasoning: readReasoning(args),
      })
    );
  },
  /**
   * Record or remove a space health ignore. One door:
   * `workspacesRouter.setHealthIgnore` (the browser's tRPC route).
   */
  synap_ignore_health_finding: async (ctx) => {
    const { toolName, args, apiKeyScopes } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const { workspaceId } = args;
    // The input takes "": an empty id is refused here.
    if (!workspaceId) {
      return ok({ error: "workspaceId is required" });
    }
    return ok(
      await setHealthIgnoreDoor(opsActor(ctx), {
        workspaceId,
        key: args.key,
        ...(args.reason !== undefined ? { reason: args.reason } : {}),
        ...(args.clear === true ? { clear: true } : {}),
        reasoning: readReasoning(args),
      })
    );
  },
  synap_update_space_brief: async (ctx) => {
    const { toolName, args, apiKeyScopes } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const { workspaceId } = args;
    // The input takes "": an empty id is refused here.
    if (!workspaceId) {
      return ok({ error: "workspaceId is required" });
    }
    return ok(
      await updateSpaceBriefGoverned({
        userId: ctx.userId,
        agentUserId: ctx.agentUserId ?? null,
        workspaceId,
        patch: args.brief,
        reasoning: readReasoning(args),
      })
    );
  },
  synap_move_entities: async (ctx) => {
    const { toolName, args, apiKeyScopes } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const entityIds = args.entityIds ?? [];
    const playbookIds = args.playbookIds ?? [];
    const automationIds = args.automationIds ?? [];
    const { workspaceId } = args;
    // Cross-field: exactly one of the three lists, non-empty.
    const named = [entityIds, playbookIds, automationIds].filter(
      (ids) => ids.length > 0
    );
    if (named.length !== 1) {
      return ok({
        error:
          "workspaceId and exactly one of entityIds, playbookIds or automationIds (non-empty) are required",
      });
    }
    if (entityIds.length === 0) {
      return ok(
        await moveObjectsDoor(opsActor(ctx), {
          objectType: playbookIds.length > 0 ? "playbook" : "automation",
          objectIds: playbookIds.length > 0 ? playbookIds : automationIds,
          workspaceId,
          reasoning: readReasoning(args),
        })
      );
    }
    return ok(
      await moveEntitiesDoor(opsActor(ctx), {
        entityIds,
        workspaceId,
        reason: readReasoning(args),
      })
    );
  },
  synap_file_into_project: async (ctx) => {
    const { toolName, args, apiKeyScopes } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const { projectId, entityIds } = args;
    // The input takes "" and []: both are refused here.
    if (!projectId || entityIds.length === 0) {
      return ok({ error: "projectId and entityIds (non-empty) are required" });
    }
    return ok(
      await fileIntoProjectDoor(opsActor(ctx), {
        projectId,
        entityIds,
        remove: args.remove === true,
        reasoning: readReasoning(args),
      })
    );
  },
  synap_grant_profile_access: async (ctx) => {
    const { toolName, args, apiKeyScopes } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const { profileId, playbookId, skillId, targetWorkspaceId } = args;
    // Cross-field: exactly one object is named.
    const named = [profileId, playbookId, skillId].filter(
      (v) => v !== undefined
    );
    if (named.length !== 1) {
      return ok({
        error:
          "targetWorkspaceId and exactly one of profileId, playbookId or skillId are required",
      });
    }
    if (profileId === undefined) {
      return ok(
        await shareWithSpaceDoor(opsActor(ctx), {
          objectType: playbookId !== undefined ? "playbook" : "skill",
          objectId: named[0]!,
          targetWorkspaceId,
          revoke: args.revoke === true,
          reasoning: readReasoning(args),
        })
      );
    }
    return ok(
      await grantProfileAccessDoor(opsActor(ctx), {
        profileId,
        targetWorkspaceId,
        workspaceId: args.workspaceId,
        reasoning: readReasoning(args),
      })
    );
  },
  /**
   * Rescope a kind (D13): which Spaces see it, and where its NEW records live.
   * Always a proposal for an agent (`changeKindScope` owns the gate).
   */
  synap_change_kind_scope: async (ctx) => {
    const { toolName, args, apiKeyScopes } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    return ok(
      await changeKindScope(opsActor(ctx), {
        profileId: args.profileId,
        scope: args.scope,
        allowedWorkspaceIds: args.allowedWorkspaceIds,
        entityScope: args.entityScope,
        ...(args.aiPosture !== undefined
          ? {
              aiPosture: args.aiPosture as {
                nearTwin: NearTwinPosture | null;
              },
            }
          : {}),
        workspaceId: args.workspaceId,
        reasoning: readReasoning(args),
      })
    );
  },
  synap_export_project_pack: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes } = ctx;
    requireScope(apiKeyScopes, "mcp.read", toolName);
    const { projectId } = args;
    // The input takes "": an empty id is refused here.
    if (!projectId) return ok({ error: "projectId is required" });
    try {
      const pack = await projectToSuitePackageDefinition({
        projectId,
        userId,
      });
      return ok({
        definition: pack.definition,
        constituents: pack.constituents,
        projectId: pack.projectId,
        projectName: pack.projectName,
        workspaceIds: pack.workspaceIds,
        requiredSlugs: pack.requiredSlugs,
        drops: [
          "commands",
          "relationDefs",
          "loops",
          "widgets",
          "sourceRoles",
          "live entity data",
        ],
        note: "Read-only. Publish EACH constituent workspace package first, then the thin suite (CLI --from-project does this). Install with projectName to mint a named engagement.",
      });
    } catch (err) {
      return ok({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },
} satisfies McpHandlerMap;

/** The acting principal for a workspace-ops door, from the MCP context. */
function opsActor(ctx: McpToolContext): WorkspaceOpsActor {
  return {
    userId: ctx.userId,
    scopes: ctx.apiKeyScopes,
    agentUserId: ctx.agentUserId ?? null,
    sessionId: ctx.sessionId ?? null,
    keyType: ctx.keyType ?? null,
    keyWorkspaceId: ctx.keyWorkspaceId ?? null,
  };
}
