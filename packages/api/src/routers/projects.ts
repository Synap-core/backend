/**
 * Projects Router — Project Management (projects TABLE)
 *
 * Projects are first-class table rows in the `projects` pgTable — NOT entities.
 * Synchronous CRUD with ProjectRepository + direct table queries.
 */

import { doorMeta } from "../access/door-rule.js";
import { z } from "zod";
import { hostedOnSchema } from "../services/projects/hosted-on.js";
import { router, podProcedure, podAdminProcedure } from "../trpc.js";
import {
  projects,
  eq,
  desc,
  asc,
  and,
  inArray,
  ilike,
  isNull,
  getDb,
  or,
} from "@synap/database";
import { entities, liveRelationWhere, relations } from "@synap/database/schema";
import { escapeLikePattern } from "../utils/like-pattern.js";
import {
  resolveStageCategory,
  type PlaybookStage,
  type PlaybookStageCategory,
} from "@synap/playbooks";
import { TRPCError } from "@trpc/server";
import {
  colorSlotSchema,
  identityIconSchema,
} from "../schemas/visual-identity.js";
import { checkPermissionOrPropose } from "../utils/permission-check.js";
import { auditLog } from "../utils/audit-log.js";
import { dispatchOwed, oweEvent } from "@synap/events";
import { paginatedInput, buildPaginatedResponse } from "../utils/pagination.js";
import { ownerPrivateVisibleWhere } from "../utils/user-visible-where.js";
import { projectMemberBranch } from "../access/project-visibility.js";
import { rosterReadFor } from "../access/session-visibility.js";
import {
  listProjectAutomations,
  loadProjectSubjects,
  setProjectAutomationMembership,
} from "../utils/project-subject.js";
import { getProjectPath } from "../services/projects/project-path.js";
import { createProjectGoverned } from "../services/projects/create-project.js";
import { placeDoubleReply } from "../services/projects/place-double.js";
import { readAdminProjectList } from "../services/projects/admin-list.js";
import { updateProjectGoverned } from "../services/projects/update-project.js";
import { deleteProjectGoverned } from "../services/projects/delete-project.js";
import {
  editableProjectsWhere,
  familyFields,
  mayEditProject,
  readProjectFamilies,
} from "../services/projects/project-parent.js";
import { fileEntitiesGoverned } from "../services/projects/file-entities.js";
import {
  listProjectOutputs,
  PROJECT_OUTPUTS_MAX_LIMIT,
} from "../services/projects/project-outputs.js";
import { AccessContext, scopedDb } from "../access/index.js";
import { entityReadVisibleWhere } from "../access/entity-read-floor.js";
import { BELONGS_TO_PROJECT } from "../utils/project-scope.js";
import { loadVisibleProject } from "../services/projects/load-visible-project.js";
import {
  PROJECT_READ_INCLUDES,
  readProjectPillarFields,
} from "../services/projects/pillar-health.js";
import {
  hydrateUsedWorkspaces,
  listWorkspacesUsedByProjects,
  USES_PURPOSE_MAX,
} from "../utils/project-workspace.js";
import { setProjectWorkspaceMembershipGoverned } from "../services/projects/project-workspace-membership.js";

// ─── Legacy project stages (READ-ONLY until the next wave) ─────────────────────

/**
 * The key the proto-track (`instantiateFromPlaybook` before tracks, 0272) wrote
 * into `projects.settings`. NOTHING WRITES IT ANY MORE: a method on a project is
 * a TRACK (`project_tracks`, services/tracks). Migration 0272 backfilled every
 * project that carried it into one track; the key and `projects.phase` are kept
 * only because `list`/`get` (`phaseCategory`), the browser board and the MCP
 * project tools still read them — they move to tracks in a later wave.
 */
export const PROJECT_STAGES_KEY = "stages";

/** The stages a project has copied, or `[]` when it was never bound to one. */
export function readProjectStages(settings: unknown): PlaybookStage[] {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    return [];
  }
  const stored = (settings as Record<string, unknown>)[PROJECT_STAGES_KEY];
  return Array.isArray(stored) ? (stored as PlaybookStage[]) : [];
}

/**
 * Resolve a project's free-text `phase` onto the CLOSED rollup category a
 * cross-project board can group on.
 *
 * This adds NO second defaulting site: the only thing done here is finding the
 * copied stage whose `key` matches the phase — the category itself always comes
 * out of `resolveStageCategory`, the ONE place that default lives. An unbound
 * project (free text, no copied stages — every project today) and a legacy
 * category-less stage therefore land on the SAME documented default, through
 * the same function, rather than on a locally invented answer.
 */
export function resolveProjectPhaseCategory(
  phase: string | null | undefined,
  settings: unknown
): PlaybookStageCategory {
  const stages = readProjectStages(settings);
  const match = phase
    ? stages.find((stage) => stage?.key === phase)
    : undefined;
  return resolveStageCategory(match);
}

/**
 * A project's icon on the wire: one emoji or `glyph:<lucide-name>`
 * (`isProjectIcon`, the one parser); `null` clears it, omitted = untouched.
 */
const projectIconInput = identityIconSchema.nullable().optional();

export const projectsRouter = router({
  /**
   * List all projects for the current user.
   *
   * podProcedure, NOT workspaceProcedure — the same reasoning `get` below
   * already carries. The WHERE is a pure USER floor (pod-personal projects the
   * caller owns, plus workspace-scoped projects in workspaces they belong to);
   * it never reads `ctx.workspaceId`, so requiring an active workspace gated a
   * read that does not use one.
   *
   * That gate is what broke the Projects app: a project is a CROSS-CUTTING lens
   * that composes with workspaces rather than living inside one, so the app is
   * reachable pod-wide — and pod-wide is precisely when the client's
   * `workspaceLink` refuses a workspace-required procedure ("No active
   * workspace for projects.list"). The list a user opens to see every project
   * they have cannot be the one read that demands they first pick a workspace.
   *
   * Pod-personal projects (NULL workspace) are ONLY visible to their owner, so
   * dropping the workspace requirement widens nothing.
   */
  list: podProcedure
    .input(
      paginatedInput
        .extend({
          status: z.enum(["active", "archived", "completed"]).optional(),
          /**
           * Only the projects the caller can edit (a picker of where to put
           * something).
           */
          editable: z.literal(true).optional(),
          /** Words in its name. */
          search: z.string().trim().max(200).optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const db = await getDb();

      const limit = input?.limit ?? 50;
      const offset = input?.offset ?? 0;

      const conditions: ReturnType<typeof eq>[] = [
        // Same floor as the `projects` VisibilityRule: owner / workspace, OR a
        // project the caller is a member of (Sites W2 member branch).
        or(
          ownerPrivateVisibleWhere(
            projects.workspaceId,
            projects.userId,
            ctx.userId
          ),
          projectMemberBranch(ctx.userId, undefined)
        )!,
      ];

      if (input?.status) {
        conditions.push(eq(projects.status, input.status));
      }
      if (input?.search) {
        conditions.push(
          ilike(projects.name, `%${escapeLikePattern(input.search)}%`)
        );
      }
      if (input?.editable) {
        conditions.push(
          await editableProjectsWhere(and(...conditions)!, ctx.userId)
        );
      }

      const results = await db
        .select()
        .from(projects)
        .where(and(...conditions))
        .orderBy(desc(projects.createdAt))
        .limit(limit + 1)
        .offset(offset);

      const { items, pagination } = buildPaginatedResponse(results, {
        limit,
        offset,
      });

      // The subject rides along on the LIST, not on a per-row follow-up: the
      // list's own headings and row titles are derived from it, so fetching it
      // separately would render every row with the generic noun first and then
      // relabel them — a visible flicker on the primary surface.
      const subjects = await loadProjectSubjects(
        db,
        items.map((p) => p.id),
        ctx.userId
      );
      const usedWorkspaces = await listWorkspacesUsedByProjects(
        db,
        items.map((p) => p.id),
        ctx.userId
      );
      const families = await readProjectFamilies(
        items.map((p) => p.id),
        ctx.userId
      );
      const withSubject = items.map((p) => ({
        ...p,
        // Its parent project and its direct sub-projects, each only when the
        // reader can see it ({id, name, status}).
        ...familyFields(families.get(p.id)),
        subject: subjects.get(p.id) ?? null,
        // Additive: the CLOSED rollup category the free-text `phase` maps onto,
        // resolved from the project's own copied stages. Sent from here so a
        // board can group without re-deriving it (and without a second
        // defaulting site) — `phase` itself is untouched.
        phaseCategory: resolveProjectPhaseCategory(p.phase, p.settings),
        // Additive INDEX: workspaces this project uses. Not an ACL.
        usedWorkspaceIds: usedWorkspaces.get(p.id) ?? [],
      }));

      return {
        items: withSubject,
        pagination,
        /** @deprecated Use `items` instead */
        projects: withSubject,
      };
    }),

  /**
   * Admin: EVERY project on the pod, as a grid card reads it (decision
   * 8ec6b558): identity, status, main goal, goal counts and the spaces it
   * uses. Pod-admin only; a constant number of queries
   * (`services/projects/admin-list.ts`). tRPC only: the Hub has no admin twin.
   */
  adminList: podAdminProcedure.query(() => readAdminProjectList()),

  /**
   * The same cards, floored on the caller (decision 8ec6b558: a pod member's
   * Projects grid): only the projects `list` shows them, and of the spaces
   * each uses only the ones they may see (`readAdminProjectList`'s viewer
   * branch). `adminList` stays the pod admin's whole-pod read.
   */
  cards: podProcedure.query(({ ctx }) =>
    readAdminProjectList({ userId: ctx.userId })
  ),

  /**
   * Get a single project by ID
   */
  get: podProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        /**
         * Opt-in parts: `["pillars"]` adds `mainGoal`, `pillars` and
         * `rootHealth` (derived per read; costly, so only when asked).
         */
        include: z.array(z.enum(PROJECT_READ_INCLUDES)).max(1).optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      // Single-object read: the WHERE is already pure user-floor (pod-personal
      // owner OR workspace-member visibility). It must not be gated by the
      // active-workspace lens, so it runs on podProcedure, not workspaceProcedure.
      const db = await getDb();

      const project = await db.query.projects.findFirst({
        where: and(
          eq(projects.id, input.id),
          // Agrees with the `projects` VisibilityRule, member branch included.
          or(
            ownerPrivateVisibleWhere(
              projects.workspaceId,
              projects.userId,
              ctx.userId
            ),
            projectMemberBranch(ctx.userId, undefined)
          )!
        ),
      });

      if (!project) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Project not found",
        });
      }

      const subjects = await loadProjectSubjects(db, [project.id], ctx.userId);
      const usedMap = await listWorkspacesUsedByProjects(
        db,
        [project.id],
        ctx.userId
      );
      const usedWorkspaceIds = usedMap.get(project.id) ?? [];
      const usedWorkspaces = await hydrateUsedWorkspaces(
        db,
        usedWorkspaceIds,
        ctx.userId
      );
      const family = (await readProjectFamilies([project.id], ctx.userId)).get(
        project.id
      );
      // Optional on the wire: a reader that cannot tell (the app SDK's sample
      // world answers this read too) leaves it out, and a page reads that as
      // "may not": it offers nothing the pod might refuse.
      const access: { mayEdit?: boolean } = {
        mayEdit: await mayEditProject(project.id, ctx.userId),
      };
      return {
        project,
        // Same two fields `list` carries.
        ...familyFields(family),
        // Whether the reader may edit it: the rule `create` checks before it
        // puts a sub-project inside (`checkProjectParent`), so a page offers
        // "Add a sub-project" only to someone the pod would let do it.
        ...access,
        subject: subjects.get(project.id) ?? null,
        // Same additive rollup field `list` carries — see there.
        phaseCategory: resolveProjectPhaseCategory(
          project.phase,
          project.settings
        ),
        // Additive INDEX: workspaces this project uses. Not an ACL.
        usedWorkspaceIds,
        usedWorkspaces,
        // Asked with `include: ["pillars"]`: where it stands, pillar by
        // pillar (derived, never stored): `mainGoal`, `pillars`,
        // `rootHealth` — a failed part is `{ status: "unavailable" }`.
        ...(input.include?.includes("pillars")
          ? await readProjectPillarFields(ctx.userId, project.id)
          : {}),
      };
    }),

  /**
   * Project Outputs — what the project's sessions PRODUCED, newest first, each
   * item naming its producing session (and track) and carrying a `ref` door.
   * The session set is the path's; the join is `focusSessions.outputs`'s,
   * batched. Session outputs only — entities merely filed in the project are
   * Context, not outputs. See `services/projects/project-outputs.ts` for the
   * visibility floors (owner-only sessions today).
   */
  outputs: podProcedure
    .input(
      z.object({
        projectId: z.string().uuid(),
        trackId: z.string().uuid().optional(),
        trackStage: z.string().min(1).max(200).optional(),
        cursor: z.string().min(1).optional(),
        limit: z
          .number()
          .int()
          .min(1)
          .max(PROJECT_OUTPUTS_MAX_LIMIT)
          .default(30),
      })
    )
    .query(async ({ ctx, input }) => {
      const result = await listProjectOutputs({
        access: AccessContext.from(ctx),
        projectId: input.projectId,
        trackId: input.trackId,
        trackStage: input.trackStage,
        cursor: input.cursor,
        limit: input.limit,
      });
      if (!result) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Project not found",
        });
      }
      return result;
    }),

  /**
   * The projects a THING is filed into (its `belongs_to_project` edges) —
   * the project chips on the thing's page (D5: a thing may sit in several).
   * The thing must be readable (NOT_FOUND otherwise, never an empty list); a
   * project the caller cannot see is left out by the access layer, never
   * named. Archived projects are included with their status. Name order.
   */
  forEntity: podProcedure
    .input(z.object({ entityId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      const [thing] = await db
        .select({ id: entities.id })
        .from(entities)
        .where(
          and(
            eq(entities.id, input.entityId),
            isNull(entities.deletedAt),
            entityReadVisibleWhere(ctx.userId)
          )
        )
        .limit(1);
      if (!thing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Entity not found" });
      }
      const filedInto = db
        .select({ id: relations.targetEntityId })
        .from(relations)
        .where(
          and(
            eq(relations.sourceEntityId, input.entityId),
            eq(relations.type, BELONGS_TO_PROJECT),
            liveRelationWhere()
          )
        );
      const rows = await scopedDb(AccessContext.from(ctx)).findMany<{
        id: string;
        name: string;
        status: string;
        colorSlot: number | null;
        icon: string | null;
        sample: boolean;
      }>(projects, {
        where: inArray(projects.id, filedInto),
        columns: {
          id: true,
          name: true,
          status: true,
          colorSlot: true,
          icon: true,
          // 0347: lets a record's project chip wear the Demo mark.
          sample: true,
        },
        orderBy: [asc(projects.name)],
      });
      return { projects: rows };
    }),

  /**
   * Project Path — the project's work sessions as a dated list (newest
   * started first), each row with blocked-by / unblocks / next move and the
   * `unitFacts` THE needs-you rule reads, plus a header of open sessions across
   * the whole path (the needs-you NUMBER is `signals.countByProject`).
   *
   * podProcedure for the same reason as `get`: a project spans workspaces, so
   * its path must not be gated by the active-workspace lens. `workspaceIds`
   * narrows within the user's own sessions; it never widens. The rows and the
   * rule live in `services/projects/project-path.ts`.
   */
  path: podProcedure
    .input(
      z.object({
        projectId: z.string().uuid(),
        workspaceIds: z.array(z.string().uuid()).max(50).optional(),
        lens: z.enum(["default", "triage", "all"]).default("default"),
        limit: z.number().int().min(1).max(100).default(50),
        offset: z.number().int().min(0).default(0),
      })
    )
    .query(async ({ ctx, input }) => {
      const result = await getProjectPath({
        userId: ctx.userId,
        // Shared sessions (human roster of their room) appear — decision C.
        roster: rosterReadFor(ctx),
        projectId: input.projectId,
        workspaceIds: input.workspaceIds,
        lens: input.lens,
        limit: input.limit,
        offset: input.offset,
      });
      if (!result) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Project not found",
        });
      }
      return result;
    }),

  /**
   * Create a new project
   */
  /**
   * Create a project.
   *
   * podProcedure — a project created with no active workspace is a POD-PERSONAL
   * project (`workspaceId: null`), which is already a first-class shape: every
   * `ctx.workspaceId` use below is `?? null` or optional, `ProjectRepository`
   * stores it, and `list` above explicitly surfaces NULL-workspace projects to
   * their owner. Only the builder forbade it, so the app could LIST projects
   * pod-wide and then fail on "New".
   *
   * Authorization is not weakened: at pod scope there is no membership to
   * verify because the authenticated bearer IS the owner (the project is
   * written with `userId: ctx.userId` and only that user can ever see it), and
   * `checkPermissionOrPropose` still runs the AGENT governance ladder — an
   * agent-authored create is proposed exactly as before.
   */
  create: podProcedure
    .input(
      z.object({
        name: z.string().min(1).max(255),
        description: z.string().optional(),
        status: z.enum(["active", "archived", "completed"]).default("active"),
        /**
         * Lifecycle position (0240). Free text by design — a consulting
         * engagement, a campaign and a product name their phases differently.
         */
        phase: z.string().max(120).optional(),
        /**
         * When this project is AIMED at (0252). Omitted = undated, which is a
         * first-class state: an undated project is not late, and nothing here
         * invents a date for one.
         *
         * A PAST date is deliberately ACCEPTED. "Late" is exactly the state this
         * column exists to make visible (`target_date < now()`), and a project
         * is routinely recorded after its deadline has already slipped —
         * refusing the input would hide the one signal the field was added for.
         *
         * `z.coerce.date()` rather than `z.date()`, for three callers, not
         * style: the typed tRPC client sends a real `Date` (superjson), raw
         * `fetch`/Hub REST sends an ISO string, and — the load-bearing one — the
         * `project/create` proposal executor replays this out of `proposals.data`,
         * which is JSONB, so an agent-proposed date comes back a STRING. A bare
         * `z.date()` would typecheck everywhere and then throw on approval only.
         * Same reason `events.read` coerces. An unparseable value still fails:
         * `coerce` builds `new Date(x)` and ZodDate rejects Invalid Date.
         *
         * `.nullable()` is NOT cosmetic symmetry with `update` — it is a guard,
         * and removing it silently corrupts data. `coerce` means `new Date(x)`,
         * and `new Date(null)` is the EPOCH, not an error: without `.nullable()`
         * short-circuiting null before the coercion runs, a caller sending
         * `targetDate: null` to mean "no deadline" would create a project dated
         * 1970-01-01 — permanently, silently overdue. (`phase` needs no such
         * guard only because `z.string()` rejects null outright.) Null and
         * omitted both land as UNDATED below.
         */
        targetDate: z.coerce.date().nullable().optional(),
        /**
         * The real-world thing this container is about, as an entity id. Written
         * as a `project --targets--> entity` link, never a column — see
         * `utils/project-subject.ts`. The UI derives the project's user-facing
         * noun and title from it.
         */
        subjectEntityId: z.string().uuid().optional(),
        settings: z.record(z.string(), z.unknown()).optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
        /** Identity-palette slot (1–12) — see `projects.update`. */
        colorSlot: colorSlotSchema.nullable().optional(),
        /** The place's mark: one emoji or `glyph:<lucide-name>` (0328). */
        icon: projectIconInput,
        /**
         * The project's HOME, chosen explicitly (else the active workspace,
         * else pod-personal). Must be live and writable by the caller; stamped
         * as a `uses` domain.
         */
        homeWorkspaceId: z.string().uuid().optional(),
        /**
         * The spaces the project uses ("parts of the job"). Each is linked
         * through the governed `setWorkspaceMembership` rules; the result
         * reports each one (`usedWorkspaces`).
         */
        usedWorkspaceIds: z.array(z.string().uuid()).max(50).optional(),
        /**
         * The project this one sits inside. The caller must be able to edit it;
         * at most 4 levels. The link gives nobody access.
         */
        parentProjectId: z.string().uuid().optional(),
        /**
         * Agent gravity evidence: existing entity ids that would belong to this
         * project. Below the pod's evidence count (`governance.project_evidence_min`,
         * caller-visible ids) an AGENT's create is filed for review, marked;
         * ignored for human creators. See `assessEvidenceGravity`.
         */
        evidenceEntityIds: z.array(z.string().uuid()).max(500).optional(),
        /**
         * Internal provenance hint for which door originated the create. Defaults
         * to "trpc"; the MCP handler forwards "mcp". Only labels metadata.
         */
        door: z.enum(["trpc", "hub-rest", "mcp"]).optional(),
        /** WHY — shown to the reviewer when an agent's create is proposed. */
        reasoning: z.string().max(2000).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // The ONE governed create path, shared with Hub REST `POST /projects`
      // (W5c): subject pre-check, agent guardrails, governance with the full
      // payload, insert, subject bind, audit, side effects. This door only
      // maps the outcome onto its result.
      const outcome = await createProjectGoverned({
        userId: ctx.userId,
        agentUserId: ctx.agentUserId ?? undefined,
        workspaceId: ctx.workspaceId ?? null,
        // The session the caller named (or its door derived), as `update` does.
        sessionId: ctx.sessionId ?? null,
        door: input.door ?? "trpc",
        name: input.name,
        description: input.description,
        status: input.status,
        phase: input.phase,
        targetDate: input.targetDate,
        subjectEntityId: input.subjectEntityId,
        settings: input.settings,
        metadata: input.metadata,
        colorSlot: input.colorSlot,
        icon: input.icon,
        homeWorkspaceId: input.homeWorkspaceId,
        usedWorkspaceIds: input.usedWorkspaceIds,
        parentProjectId: input.parentProjectId,
        evidenceEntityIds: input.evidenceEntityIds,
        ...(input.reasoning ? { reasoning: input.reasoning } : {}),
      });

      if (outcome.status === "deduped") return outcome;
      if (outcome.status === "proposed") {
        return {
          status: "proposed",
          projectId: "",
          proposalId: outcome.proposalId,
          // Why it waits, when the duplicate door is why (B2).
          ...(outcome.duplicateCheck
            ? { duplicateCheck: outcome.duplicateCheck }
            : {}),
          ...placeDoubleReply(outcome.doubles),
        };
      }
      // The row without the repo's dedup signals (they ride separately).
      const { deduped: _d, dedupCandidates: _c, ...project } = outcome.row;
      return {
        status: "created",
        projectId: outcome.projectId,
        // The created project (home, colour, icon …) — a caller that enters
        // the new place renders it without a second read.
        project,
        ...placeDoubleReply(outcome.doubles),
        ...(outcome.usedWorkspaces
          ? { usedWorkspaces: outcome.usedWorkspaces }
          : {}),
        // Present ONLY when a subject was requested. `false` = the project was
        // created but the binding did not land (the entity became unreachable
        // between the pre-check and the write) — the caller should surface that
        // rather than showing a silently unbound project.
        ...(outcome.subjectBound !== undefined
          ? { subjectBound: outcome.subjectBound }
          : {}),
        ...(outcome.row.dedupCandidates
          ? { dedupCandidates: outcome.row.dedupCandidates }
          : {}),
      };
    }),

  /**
   * Update an existing project
   */
  /**
   * Update a project.
   *
   * podProcedure + gate on the LOADED PROJECT's workspace, not `ctx.workspaceId`.
   * Two bugs in one: (1) it 400'd pod-wide, so a pod-personal project — which
   * has no workspace at all — could never be edited from the lens it lives in;
   * (2) it gated on the caller's ACTIVE LENS rather than the row, which is the
   * "gate on the loaded row's workspaceId, never request-supplied" rule this
   * codebase states explicitly. Editing a workspace-A project while workspace B
   * was active checked the wrong workspace's permissions.
   */
  update: podProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        name: z.string().min(1).max(255).optional(),
        description: z.string().optional(),
        status: z.enum(["active", "archived", "completed"]).optional(),
        /** Lifecycle position (0240). `null` clears it. */
        phase: z.string().max(120).nullable().optional(),
        /**
         * Target date (0252). Omitted = untouched; `null` CLEARS it — dropping a
         * deadline is a real act ("this is no longer time-boxed"), and it must be
         * expressible or the only way to undo a mis-typed date is to leave a
         * wrong one in place. Same two-state idiom as `phase` directly above.
         *
         * Past dates accepted; `z.coerce.date()` for the three callers — see the
         * matching field on `create` for both arguments in full.
         */
        targetDate: z.coerce.date().nullable().optional(),
        /**
         * The project's colour as an identity-palette SLOT (1–12), never a
         * hex — see `projects.color_slot` (0271). `null` clears the choice.
         */
        colorSlot: colorSlotSchema.nullable().optional(),
        /** The place's mark (0328). `null` clears it. */
        icon: projectIconInput,
        /**
         * SAMPLE (demo) data (0347): its records leave every listing and fire
         * only automations scoped to this project. Governed like the rest.
         */
        sample: z.boolean().optional(),
        /**
         * Rebind the container's subject entity. `null` unbinds it (the project
         * falls back to its plain typed name). Omitted = untouched.
         */
        subjectEntityId: z.string().uuid().nullable().optional(),
        /**
         * D6: move the project's HOME to another workspace (the domain it is
         * filed under). Governed like every other field here (gate on the
         * project's CURRENT workspace), AND the caller must be able to write
         * the TARGET — checked before the gate, so an agent cannot even file a
         * proposal into a workspace its user cannot write. The new home is
         * stamped as a `uses` domain; the project's entities, sessions and
         * existing `uses` edges stay where they are.
         */
        homeWorkspaceId: z.string().uuid().optional(),
        /**
         * The project's MAIN GOAL (0423): one of its own live goals. `null`
         * clears it; omitted = untouched. Governed with the rest of the patch.
         */
        mainGoalId: z.string().uuid().nullable().optional(),
        /**
         * The project this one sits inside. `null` clears it; omitted =
         * untouched. No loops, at most 4 levels; it gives nobody access.
         */
        parentProjectId: z.string().uuid().nullable().optional(),
        settings: z.record(z.string(), z.unknown()).optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
        /**
         * The link to the project that lives in another pod (a team pod):
         * `metadata.hostedOn`, merged so no other key is lost. `null` removes
         * it; omitted = untouched. A pointer, never a copy (`hosted-on.ts`).
         */
        hostedOn: hostedOnSchema.nullable().optional(),
        /**
         * WHY this change, in the caller's words — shown to the reviewer when
         * the gate files a proposal. Not part of the patch: never stored on the
         * project and never replayed by the `project/update` executor.
         */
        reasoning: z.string().max(2000).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // The ONE governed update (`services/projects/update-project.ts`),
      // shared with Hub REST `PATCH /projects/:id`.
      const { id, reasoning, ...patch } = input;
      const outcome = await updateProjectGoverned({
        id,
        userId: ctx.userId,
        // Parity with create: agents must be attributed or the gate treats
        // the write as human and can auto-apply ungoverned.
        agentUserId: ctx.agentUserId ?? undefined,
        // The session the caller named (or its door derived), as `file` does.
        sessionId: ctx.sessionId ?? null,
        reasoning,
        ...patch,
      });
      if (outcome.status === "proposed") {
        return {
          status: "proposed",
          proposalId: outcome.proposalId,
          reviewPath: outcome.reviewPath,
          reviewUrl: outcome.reviewUrl,
        };
      }
      return { status: "updated" };
    }),

  /**
   * FILE existing records into this project — or, with `remove`, take them
   * back out. The ONE governed door (`services/projects/file-entities.ts`),
   * shared with Hub REST `POST /projects/:projectId/file` and MCP
   * `synap_file_into_project`: project visible + every record writable by the
   * caller, then the gate (`project/file_entities` with forcePropose; un-file
   * is `link/delete`), one proposal for the whole batch.
   */
  fileEntities: podProcedure
    .input(
      z.object({
        projectId: z.string().uuid(),
        entityIds: z.array(z.string().uuid()).min(1).max(500),
        /** true = un-file (remove the belongs_to_project edges). */
        remove: z.boolean().optional(),
        /** Shown to the reviewer when the gate files a proposal. */
        reasoning: z.string().max(2000).optional(),
      })
    )
    .mutation(async ({ input, ctx }) =>
      fileEntitiesGoverned({
        userId: ctx.userId,
        // Attribution: without it an agent's filing reads as the owner's own
        // and executes. The gate also reads the ambient acting agent.
        agentUserId: ctx.agentUserId ?? undefined,
        projectId: input.projectId,
        entityIds: input.entityIds,
        remove: input.remove === true,
        reasoning: input.reasoning,
        // The session the caller works in (MCP: the one it named, or the one
        // its door derived). A NAMED session's project is a project the
        // person named (FB1020 B3, `own-organise.ts`); a derived one names
        // nothing. Without it only `set_project_focus` could name the project
        // (dogfood ea47d64e).
        sessionId: ctx.sessionId ?? null,
      })
    ),

  /**
   * The automations enrolled in this project — tier 3 under tier 1.
   *
   * Reads the `automation --member_of--> project` edges (see
   * `utils/project-subject.ts` for why this is an edge and not a column).
   * podProcedure, matching `get`: a project's own page must not be gated by the
   * active-workspace lens.
   */
  automations: podProcedure
    .input(z.object({ projectId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();

      // The PROJECT must be visible first — the same floor `get` applies.
      // Without it, passing any project id returned the automations of yours
      // enrolled in it: not a content leak (they are already your automations),
      // but it discloses the RELATIONSHIP "this automation belongs to that
      // project" for a project the caller cannot see.
      const project = await loadVisibleProject(db, input.projectId, ctx.userId);
      if (!project) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Project not found",
        });
      }

      return {
        items: await listProjectAutomations(db, input.projectId, ctx.userId),
      };
    }),

  /**
   * Enrol or withdraw an automation from a project.
   *
   * Governed as a `project` update — the project is the thing whose composition
   * changes, and gating on the automation instead would let anyone who can edit
   * an automation silently add it to someone else's container.
   */
  // podProcedure: it already loads the project and gates on the PROJECT's
  // workspace (see below), so the caller's active lens is irrelevant — and a
  // project's own tab must work from the lens the project is reachable in.
  setAutomationMembership: podProcedure
    .input(
      z.object({
        projectId: z.string().uuid(),
        automationId: z.string().uuid(),
        member: z.boolean(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();

      // Load the PROJECT first and gate on ITS workspace — never on
      // `ctx.workspaceId`, which is only the caller's active lens. Gating on the
      // lens meant a member of workspace A could enrol an automation into a
      // project in workspace B they cannot see: the permission check passed
      // against A, and nothing downstream ever looked at the project's own
      // workspace. This is the "gate on the LOADED row's workspaceId, never
      // request-supplied" rule.
      const project = await loadVisibleProject(db, input.projectId, ctx.userId);
      if (!project) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Project not found",
        });
      }

      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        agentUserId: ctx.agentUserId ?? undefined,
        workspaceId: project.workspaceId ?? undefined,
        subjectType: "project",
        action: "update",
        data: {
          id: input.projectId,
          automationId: input.automationId,
          member: input.member,
        },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return { status: "proposed" as const, proposalId: perm.proposalId };
      }

      // The edge and its fact commit together (durable events W-d, E-β2): a
      // composition change IS a project update — without its fact it was
      // audited but invisible to the event spine, so nothing downstream
      // (feeds, detectors, cache invalidation) could see an automation join
      // or leave a container. `update` owes it; this door must too.
      const out = await db.transaction(async (tx) => {
        const set = await setProjectAutomationMembership({
          db: tx,
          projectId: input.projectId,
          automationId: input.automationId,
          // The EDGE belongs to the project's workspace, not the caller's
          // lens — it is what scopes the edge for every later read.
          workspaceId: project.workspaceId,
          member: input.member,
          actingUserId: ctx.userId,
        });
        if (!set.ok) return set;
        return {
          ok: true as const,
          owed: await oweEvent(tx, {
            subjectType: "project",
            action: "update",
            subjectId: input.projectId,
            userId: ctx.userId,
            workspaceId: project.workspaceId ?? null,
            agentUserId: ctx.agentUserId ?? null,
            sessionId: ctx.sessionId ?? null,
            data: {},
            delivery: "full",
          }),
        };
      });
      if (!out.ok) {
        throw new TRPCError({ code: "NOT_FOUND", message: out.reason });
      }
      const { owed } = out;

      // The audit row IS the fact's one events row (same type, the owed id).
      await auditLog({
        subjectType: "project",
        action: "update",
        phase: "completed",
        subjectId: input.projectId,
        userId: ctx.userId,
        workspaceId: project.workspaceId ?? undefined,
        id: owed.id,
        timestamp: owed.at,
      });
      await dispatchOwed(owed);

      return { status: "updated" as const };
    }),

  /**
   * Link or unlink a workspace to a project — the project's cross-cutting INDEX.
   *
   * `project --uses--> workspace`. The project must be visible (loaded first,
   * gated on its own workspace, same floor `loadVisibleProject` enforces).
   * The workspace is checked via `checkLinkEndpointsVisible` before the gate:
   * an unreachable workspace must not become a proposal the approval would
   * never resolve. Removal is idempotent — `unlinkProjectFromWorkspace`
   * reports `rows: 0` when there was nothing to delete rather than erroring.
   *
   * Governed at pod scope (`workspaceId: null`) because a project is a
   * cross-cutting lens and lives outside any single workspace; the gate reads
   * the caller's RBAC across all visible workspaces. An agent always proposes;
   * a human may auto-apply depending on their governance rule.
   */
  setWorkspaceMembership: podProcedure
    .input(
      z.object({
        projectId: z.string().uuid(),
        workspaceId: z.string().uuid(),
        member: z.boolean(),
        /**
         * What the project needs from this space — the pillar's one line
         * (`uses` `metadata.purpose`). With `member: true` only; `null`
         * clears it, omitted leaves it.
         */
        purpose: z.string().max(USES_PURPOSE_MAX).nullable().optional(),
        /** Shown to the reviewer when the gate files a proposal. */
        reasoning: z.string().max(2000).optional(),
      })
    )
    .mutation(async ({ ctx, input }) =>
      // The ONE governed `uses` writer (`services/projects/
      // project-workspace-membership.ts`), shared with `projects.create`'s
      // `usedWorkspaceIds` and MCP `synap_project_use_workspace`.
      setProjectWorkspaceMembershipGoverned({
        userId: ctx.userId,
        agentUserId: ctx.agentUserId ?? undefined,
        sessionId: ctx.sessionId ?? null,
        projectId: input.projectId,
        workspaceId: input.workspaceId,
        member: input.member,
        ...(input.purpose !== undefined ? { purpose: input.purpose } : {}),
        ...(input.reasoning ? { reasoning: input.reasoning } : {}),
        door: "projects.setWorkspaceMembership",
      })
    ),

  /**
   * Delete a project
   */
  delete: podProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.delete",
        target: { on: "row", table: "projects", field: "id" },
      })
    )
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ input, ctx }) => {
      // The ONE governed delete, shared with Hub REST `DELETE /projects/:id`
      // (`services/projects/delete-project.ts`): pod-wide must work (a
      // pod-personal project has no workspace to be active in), and the gate's
      // subject is the PROJECT's workspace, never the caller's lens.
      const outcome = await deleteProjectGoverned({
        id: input.id,
        userId: ctx.userId,
        agentUserId: ctx.agentUserId ?? undefined,
      });
      if (outcome.status === "proposed") {
        return { status: "proposed", proposalId: outcome.proposalId };
      }
      return { status: "deleted" };
    }),
});
