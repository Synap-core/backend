/**
 * Hub REST — Projects (projects TABLE, NOT entities)
 *
 * CRUD for first-class project rows in the `projects` pgTable.
 * Auth: Hub Protocol API key (Bearer). All writes go through governance.
 */

import { hubDoor } from "../../../access/door-rule.js";
import { readProjectPillarFields } from "../../../services/projects/pillar-health.js";
import { z } from "zod";
import {
  colorSlotSchema,
  identityIconSchema,
} from "../../../schemas/visual-identity.js";
import {
  pagePreviewKeys,
  db,
  projects,
  entities,
  workspaces,
  liveRelationWhere,
  relations,
  documents,
  documentVersions,
  eq,
  ne,
  and,
  or,
  isNull,
  inArray,
  desc,
  drizzleSql,
  listableEntityWhere,
  isNotNull,
  notInArray,
  ownedByPersonSql,
} from "@synap/database";
import { dispatchOwed, oweEvents, type OwedFact } from "@synap/events";
import { storage } from "@synap/storage";
import {
  buildDigestSummary,
  hasScope,
  httpStatusForTrpcError,
  errCode,
  logger,
  requireUuidParam,
  type HubHono,
  rejectAgentPurger,
} from "./_shared.js";
import { jsonGoverned } from "../proposal-response.js";
import { getConfinedWorkspace } from "../confine-workspace.js";
import { getProjectPath } from "../../../services/projects/project-path.js";
import {
  createProjectGoverned,
  type CreateProjectGovernedOutcome,
} from "../../../services/projects/create-project.js";
import { placeDoubleReply } from "../../../services/projects/place-double.js";
import { updateProjectGoverned } from "../../../services/projects/update-project.js";
import {
  lockProjectTree,
  readProjectFamilies,
  removeProjectParentLinks,
} from "../../../services/projects/project-parent.js";
import { deleteProjectGoverned } from "../../../services/projects/delete-project.js";
import { mayDeleteProject } from "../../../services/projects/may-delete-project.js";
import {
  listProjectOutputs,
  PROJECT_OUTPUTS_MAX_LIMIT,
} from "../../../services/projects/project-outputs.js";
import { AccessContext } from "../../../access/index.js";
import {
  hydrateUsedWorkspaces,
  listWorkspacesUsedByProjects,
} from "../../../utils/project-workspace.js";
import { ownerPrivateVisibleWhere } from "../../../utils/user-visible-where.js";
import {
  accessScopeWhere,
  projectLensWhere,
} from "../../../utils/project-scope.js";

/** One emoji or `glyph:<lucide-name>` (`isProjectIcon`); `null` clears. */
const ProjectIconSchema = identityIconSchema.nullable().optional();

const CreateProjectSchema = z.object({
  name: z.string().min(1).max(255),
  description: z.string().optional(),
  status: z.enum(["active", "archived", "completed"]).default("active"),
  /** Lifecycle position — same field as tRPC `projects.create`. */
  phase: z.string().max(120).optional(),
  /**
   * Deadline. `.nullable()` BEFORE the coercion is a guard, not symmetry:
   * `new Date(null)` is the epoch (see tRPC `projects.create`).
   */
  targetDate: z.coerce.date().nullable().optional(),
  /** The real-world thing this project is about — bound as `project --targets--> entity`. */
  subjectEntityId: z.string().uuid().optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  workspaceId: z.string().uuid().optional(),
  /** Identity-palette slot (1–12) — parity with tRPC `projects.create`. */
  colorSlot: colorSlotSchema.nullable().optional(),
  /** One emoji or `glyph:<lucide-name>` (0328) — parity with tRPC. */
  icon: ProjectIconSchema,
  /**
   * An explicitly chosen home: wins over `workspaceId`, must be writable, is
   * stamped as a `uses` domain (parity with tRPC `projects.create`).
   */
  homeWorkspaceId: z.string().uuid().optional(),
  /** The spaces the project uses — each linked through the governed door. */
  usedWorkspaceIds: z.array(z.string().uuid()).max(50).optional(),
  /** The project this one sits inside (parity with tRPC). */
  parentProjectId: z.string().uuid().optional(),
  /**
   * Agent gravity evidence: existing entity ids that would belong to this
   * project. Required (≥5, caller-visible) for AGENT-initiated creates; ignored
   * for human/operator creators.
   */
  evidenceEntityIds: z.array(z.string().uuid()).max(500).optional(),
});

const UpdateProjectSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  description: z.string().optional(),
  status: z.enum(["active", "archived", "completed"]).optional(),
  /** Lifecycle position. `null` clears it; omitted = untouched. */
  phase: z.string().max(120).nullable().optional(),
  /** Deadline. `null` clears it; omitted = untouched. */
  targetDate: z.coerce.date().nullable().optional(),
  /** Identity-palette slot (1–12). `null` clears it (parity with tRPC). */
  colorSlot: colorSlotSchema.nullable().optional(),
  /** The place's mark (0328). `null` clears it (parity with tRPC). */
  icon: ProjectIconSchema,
  /** SAMPLE (demo) data (0347) — parity with tRPC `projects.update`. */
  sample: z.boolean().optional(),
  /** Rebind the subject entity; `null` unbinds (parity with tRPC). */
  subjectEntityId: z.string().uuid().nullable().optional(),
  /**
   * D6: move the project's HOME workspace. Governed with the rest of the
   * patch; the caller must also be able to write the target (checked before
   * the gate — same helper as the tRPC `projects.update`).
   */
  homeWorkspaceId: z.string().uuid().optional(),
  /** The project's main goal (0423): one of its live goals; `null` clears. */
  mainGoalId: z.string().uuid().nullable().optional(),
  /** The project this one sits inside; `null` clears (parity with tRPC). */
  parentProjectId: z.string().uuid().nullable().optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  /** Why — shown to the reviewer; never stored on the project. */
  reasoning: z.string().max(2000).optional(),
});

export function registerProjectsRoutes(app: HubHono): void {
  // List projects for the authenticated user
  app.get("/projects", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    const userId = c.get("userId");
    const status = c.req.query("status") ?? undefined;
    const limit = Math.min(parseInt(c.req.query("limit") ?? "50") || 50, 100);

    const conditions: ReturnType<typeof eq>[] = [
      // Dual-mode scoping (parity with tRPC projectsRouter):
      // Pod-wide projects (NULL workspace): only visible to their owner
      // Workspace-scoped projects: visible to all workspace members
      ownerPrivateVisibleWhere(projects.workspaceId, projects.userId, userId)!,
    ];
    if (status) conditions.push(eq(projects.status, status as any));

    const rows = await db
      .select()
      .from(projects)
      .where(and(...conditions))
      .orderBy(desc(projects.createdAt))
      .limit(limit);

    // Additive INDEX (parity with tRPC `projects.list` and GET /projects/:id):
    // the workspaces each project runs through. One batch query. Not an ACL.
    const usedByProject = await listWorkspacesUsedByProjects(
      db,
      rows.map((r) => r.id),
      userId
    );
    // Parent and sub-projects, each only when the reader can see it.
    const families = await readProjectFamilies(
      rows.map((r) => r.id),
      userId
    );
    return c.json(
      rows.map((r) => ({
        ...r,
        parent: families.get(r.id)?.parent ?? null,
        children: families.get(r.id)?.children ?? [],
        usedWorkspaceIds: usedByProject.get(r.id) ?? [],
      }))
    );
  });

  // Project data digest — deterministic "understand existing data before
  // acting" briefing aggregated across the project's linked workspaces (entities
  // filed into the project via belongs_to_project). Registered BEFORE
  // /projects/:id so the `/:projectId/digest` literal suffix resolves cleanly.
  // Scoping = the canonical entity floor (accessScopeWhere) AND the project lens
  // (projectLensWhere) — the lens only narrows, never widens (no leak).
  app.get("/projects/:projectId/digest", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    const userId = c.get("userId");
    const parsed = z
      .object({ projectId: z.string().uuid() })
      .safeParse({ projectId: c.req.param("projectId") });
    if (!parsed.success) {
      return c.json(
        { error: "Invalid projectId", details: parsed.error.issues },
        400
      );
    }
    const { projectId } = parsed.data;

    // Access gate + name resolution — same visibility predicate as GET /projects/:id.
    const project = await db.query.projects.findFirst({
      where: and(
        eq(projects.id, projectId),
        ownerPrivateVisibleWhere(projects.workspaceId, projects.userId, userId)!
      ),
      columns: { id: true, name: true },
    });
    if (!project) return c.json({ error: "Project not found" }, 404);

    const baseWhere = and(
      isNull(entities.deletedAt),
      accessScopeWhere({
        workspaceIdColumn: entities.workspaceId,
        entityIdColumn: entities.id,
        ownerColumn: entities.userId,
        userId,
      }),
      projectLensWhere(entities.id, projectId),
      // THE listing rule (probe rows); the project lens keeps demo rows.
      listableEntityWhere({ projectLens: projectId })
    );

    const [countRows, byWorkspaceRows, recentRows] = await Promise.all([
      db
        .select({
          profileSlug: entities.type,
          count: drizzleSql<number>`cast(count(*) as integer)`,
        })
        .from(entities)
        .where(baseWhere)
        .groupBy(entities.type),
      db
        .select({
          workspaceId: entities.workspaceId,
          count: drizzleSql<number>`cast(count(*) as integer)`,
        })
        .from(entities)
        .where(baseWhere)
        .groupBy(entities.workspaceId),
      db
        .select({
          id: entities.id,
          title: entities.title,
          profileSlug: entities.type,
          workspaceId: entities.workspaceId,
          updatedAt: entities.updatedAt,
        })
        .from(entities)
        .where(baseWhere)
        .orderBy(desc(entities.updatedAt))
        .limit(10),
    ]);

    const counts: Record<string, number> = {};
    for (const row of countRows) counts[row.profileSlug] = row.count;
    const total = countRows.reduce((sum, r) => sum + r.count, 0);

    // Resolve workspace names for the byWorkspace breakdown (null = pod-wide).
    const wsIds = byWorkspaceRows
      .map((r) => r.workspaceId)
      .filter((id): id is string => id != null);
    const wsNameRows = wsIds.length
      ? await db
          .select({ id: workspaces.id, name: workspaces.name })
          .from(workspaces)
          .where(inArray(workspaces.id, wsIds))
      : [];
    const wsNameById = new Map(wsNameRows.map((w) => [w.id, w.name]));
    const byWorkspace = byWorkspaceRows.map((r) => ({
      workspaceId: r.workspaceId,
      name: r.workspaceId
        ? (wsNameById.get(r.workspaceId) ?? "Unknown")
        : "Pod-wide",
      total: r.count,
    }));

    const keyEntities = recentRows.map((r) => ({
      id: r.id,
      title: r.title,
      profileSlug: r.profileSlug,
      workspaceId: r.workspaceId,
      updatedAt: r.updatedAt,
    }));

    const summary = buildDigestSummary(
      `Project '${project.name}'`,
      total,
      counts,
      keyEntities,
      byWorkspace.length > 0
        ? `spanning ${byWorkspace.length} workspace${
            byWorkspace.length === 1 ? "" : "s"
          }`
        : undefined
    );

    return c.json({
      projectId,
      name: project.name,
      total,
      counts,
      byWorkspace,
      keyEntities,
      summary,
    });
  });

  // GET /projects/:projectId/path — Project Path: the project's work sessions as
  // a dated list with blocked-by / unblocks / next move per row. Registered
  // BEFORE /projects/:id, like /digest. The service floors sessions on the
  // acting user; a workspace-bound service key is pinned to its workspace
  // (a request naming another workspace is 403, none named ⇒ the bound one).
  //
  // `lens` defaults to `all` here — the agent-door default the session list
  // doors share (`session-list-doors-project-kind` tripwire); tRPC `path`, the
  // person's surface, defaults to `default`.
  app.get("/projects/:projectId/path", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    const userId = c.get("userId");
    const parsed = z
      .object({
        projectId: z.string().uuid(),
        workspaceIds: z.array(z.string().uuid()).max(50),
        lens: z.enum(["default", "triage", "all"]).default("all"),
        limit: z.coerce.number().int().min(1).max(100).default(50),
        offset: z.coerce.number().int().min(0).default(0),
      })
      .safeParse({
        projectId: c.req.param("projectId"),
        workspaceIds: (c.req.query("workspaceIds") ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        lens: c.req.query("lens") ?? undefined,
        limit: c.req.query("limit") ?? undefined,
        offset: c.req.query("offset") ?? undefined,
      });
    if (!parsed.success) {
      return c.json(
        { error: "Invalid request", details: parsed.error.issues },
        400
      );
    }
    const { projectId, lens, limit, offset } = parsed.data;

    try {
      const requested = parsed.data.workspaceIds;
      const pinned = getConfinedWorkspace(c, undefined);
      const workspaceIds = requested.length
        ? requested.map((id) => getConfinedWorkspace(c, id) as string)
        : pinned
          ? [pinned]
          : undefined;

      const result = await getProjectPath({
        userId,
        projectId,
        workspaceIds,
        lens,
        limit,
        offset,
      });
      if (!result) return c.json({ error: "Project not found" }, 404);
      return c.json(result);
    } catch (err) {
      logger.error({ err, projectId }, "project path failed");
      return c.json(
        { error: "Failed to read project path" },
        httpStatusForTrpcError(err)
      );
    }
  });

  // GET /projects/:projectId/outputs — what the project's sessions PRODUCED,
  // newest first (`services/projects/project-outputs.ts`, the same read as
  // tRPC `projects.outputs`). Registered BEFORE /projects/:id. A
  // workspace-bound service key is pinned to its workspace, as on /path.
  app.get("/projects/:projectId/outputs", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    const parsed = z
      .object({
        projectId: z.string().uuid(),
        trackId: z.string().uuid().optional(),
        trackStage: z.string().min(1).max(200).optional(),
        cursor: z.string().min(1).optional(),
        limit: z.coerce
          .number()
          .int()
          .min(1)
          .max(PROJECT_OUTPUTS_MAX_LIMIT)
          .default(30),
      })
      .safeParse({
        projectId: c.req.param("projectId"),
        trackId: c.req.query("trackId") ?? undefined,
        trackStage: c.req.query("trackStage") ?? undefined,
        cursor: c.req.query("cursor") ?? undefined,
        limit: c.req.query("limit") ?? undefined,
      });
    if (!parsed.success) {
      return c.json(
        { error: "Invalid request", details: parsed.error.issues },
        400
      );
    }
    const { projectId, trackId, trackStage, cursor, limit } = parsed.data;
    try {
      const pinned = getConfinedWorkspace(c, undefined);
      const result = await listProjectOutputs({
        access: AccessContext.agent({
          userId: c.get("userId"),
          agentUserId: c.get("agentUserId") as string | undefined,
        }),
        projectId,
        trackId,
        trackStage,
        cursor,
        limit,
        workspaceIds: pinned ? [pinned] : undefined,
      });
      if (!result) return c.json({ error: "Project not found" }, 404);
      return c.json(result);
    } catch (err) {
      // The caller's own error (an unreadable cursor) says what it is.
      // Invalid cursor is the only BAD_REQUEST `listProjectOutputs` throws.
      if (errCode(err) === "BAD_REQUEST") {
        return c.json({ error: "Invalid cursor" }, 400);
      }
      logger.error({ err, projectId }, "project outputs failed");
      return c.json(
        { error: "Failed to read project outputs" },
        httpStatusForTrpcError(err)
      );
    }
  });

  // POST /projects/:id/purge — DESTRUCTIVE owner teardown.
  //
  // Hard-removes a project plus the POD-WIDE entities filed EXCLUSIVELY into it
  // (those linked to no OTHER project) that the purging person owns, themselves
  // or through their agent. Every other member is only unfiled. Workspace-scoped
  // member entities are intentionally left for the workspace purge. This
  // DELIBERATELY bypasses the proposal flow — it is an explicit, confirm-gated
  // owner action and does NOT call checkPermissionOrPropose(), so it never
  // returns { status: "proposed" }.
  //
  // Registered BEFORE /projects/:id (the `/:id/purge` literal suffix is a
  // distinct path so it resolves cleanly ahead of the dynamic catch-all).
  app.post(
    "/projects/:id/purge",
    hubDoor({
      class: "person-only",
      act: "record.delete",
      target: { on: "row", table: "projects", field: "id" },
    }),
    async (c) => {
      // write-gate: ungated by design — a person's own name-confirmed teardown, never a proposal: agent credentials are refused (rejectAgentPurger) and only the creator or a workspace owner/admin passes, as POST /workspaces/:id/purge.
      const agentRefusal = rejectAgentPurger(c, "project");
      if (agentRefusal) return agentRefusal;
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
        return c.json(
          { error: "Insufficient scope: hub-protocol.write required" },
          403
        );
      }

      const userId = c.get("userId") as string;
      const id = requireUuidParam(c, "id");
      if (id instanceof Response) return id;

      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return c.json({ error: "Invalid JSON body" }, 400);
      }
      const parsed = z.object({ confirm: z.string() }).safeParse(body);
      if (!parsed.success) {
        return c.json(
          { error: "Invalid body", details: parsed.error.issues },
          400
        );
      }

      // 404 — project must exist.
      const exists = await db.query.projects.findFirst({
        where: eq(projects.id, id),
        columns: { id: true, name: true, userId: true, workspaceId: true },
      });
      if (!exists) return c.json({ error: "Project not found" }, 404);

      // 403 — who may delete it: one rule, `mayDeleteProject`.
      const may = await mayDeleteProject(exists, userId);
      if (!may.allowed) return c.json({ error: may.reason }, 403);

      // 400 — confirm must equal the project name exactly.
      if (parsed.data.confirm !== exists.name) {
        return c.json(
          {
            error: "confirm does not match the project name. Purge cancelled.",
          },
          400
        );
      }

      const BELONGS_TO_PROJECT = "belongs_to_project";

      try {
        const result = await db.transaction(async (tx) => {
          // 0) The project tree, before any row (the order every door takes).
          await lockProjectTree(tx);
          // 1) belongs_to_project edges for THIS project → member entity ids.
          //    target_entity_id holds the PROJECT id; source_entity_id is the member.
          const memberRows = await tx
            .select({ sourceEntityId: relations.sourceEntityId })
            .from(relations)
            .where(
              and(
                eq(relations.type, BELONGS_TO_PROJECT),
                eq(relations.targetEntityId, id),
                liveRelationWhere()
              )
            );
          const memberEntityIds = Array.from(
            new Set(
              memberRows
                .map((r) => r.sourceEntityId)
                .filter((x): x is string => !!x)
            )
          );

          // The reply and the log count only the links of the person's own
          // records.
          const ownIds = new Set(
            memberEntityIds.length
              ? (
                  await tx
                    .select({ id: entities.id })
                    .from(entities)
                    .where(
                      and(
                        inArray(entities.id, memberEntityIds),
                        ownedByPersonSql(entities.userId, userId)
                      )
                    )
                ).map((e) => e.id)
              : []
          );
          const ownLinks = memberRows.filter(
            (r) => r.sourceEntityId && ownIds.has(r.sourceEntityId)
          ).length;

          // 2) Of the members, hard-delete ONLY the pod-wide ones
          //    (workspaceId IS NULL) that are the person's own and belong to NO
          //    OTHER project. A record with no space belongs to its owner alone;
          //    documents, blobs, edges and de-index facts follow from this list.
          let podWideExclusive: Array<{
            id: string;
            documentId: string | null;
          }> = [];
          if (memberEntityIds.length) {
            const podWide = await tx
              .select({ id: entities.id, documentId: entities.documentId })
              .from(entities)
              .where(
                and(
                  inArray(entities.id, memberEntityIds),
                  isNull(entities.workspaceId),
                  ownedByPersonSql(entities.userId, userId)
                )
              );

            if (podWide.length) {
              // Which of these pod-wide members are linked to ANOTHER project?
              const sharedRows = await tx
                .select({ sourceEntityId: relations.sourceEntityId })
                .from(relations)
                .where(
                  and(
                    eq(relations.type, BELONGS_TO_PROJECT),
                    inArray(
                      relations.sourceEntityId,
                      podWide.map((e) => e.id)
                    ),
                    ne(relations.targetEntityId, id),
                    liveRelationWhere()
                  )
                );
              const sharedIds = new Set(
                sharedRows.map((r) => r.sourceEntityId)
              );
              podWideExclusive = podWide.filter((e) => !sharedIds.has(e.id));
            }
          }
          const deleteEntityIds = podWideExclusive.map((e) => e.id);

          // Collect the deleted entities' linked documents + storage keys
          // (mirror purgeWorkspaceData's blob handling) for post-commit cleanup.
          const linkedDocIds = podWideExclusive
            .map((e) => e.documentId)
            .filter((d): d is string => !!d);
          let docRows: Array<{
            id: string;
            storageKey: string | null;
            metadata: unknown;
          }> = [];
          if (linkedDocIds.length) {
            docRows = await tx
              .select({
                id: documents.id,
                storageKey: documents.storageKey,
                metadata: documents.metadata,
              })
              .from(documents)
              .where(
                and(
                  inArray(documents.id, linkedDocIds),
                  // A document another record still uses stays with it.
                  notInArray(
                    documents.id,
                    tx
                      .select({ id: entities.documentId })
                      .from(entities)
                      .where(
                        and(
                          isNotNull(entities.documentId),
                          notInArray(entities.id, deleteEntityIds)
                        )
                      )
                  )
                )
              );
          }
          const documentIds = Array.from(new Set(docRows.map((d) => d.id)));
          const docStorageKeys = docRows
            .map((d) => d.storageKey)
            .filter((k): k is string => !!k);
          const versionStorageKeys = documentIds.length
            ? (
                await tx
                  .select({ storageKey: documentVersions.storageKey })
                  .from(documentVersions)
                  .where(inArray(documentVersions.documentId, documentIds))
              )
                .map((d: { storageKey: string | null }) => d.storageKey)
                .filter((k: string | null): k is string => !!k)
            : [];
          const storageKeys = Array.from(
            new Set([
              ...docStorageKeys,
              ...versionStorageKeys,
              ...docRows.flatMap((d) => pagePreviewKeys(d.metadata)),
            ])
          );

          // 3) Delete the pod-wide-exclusive entities + ALL relations touching
          //    them (as source OR target) so no dangling edges remain, plus their
          //    now-unreferenced documents.
          if (deleteEntityIds.length) {
            await tx
              .delete(relations)
              .where(
                or(
                  inArray(relations.sourceEntityId, deleteEntityIds),
                  inArray(relations.targetEntityId, deleteEntityIds)
                )
              );
            await tx
              .delete(entities)
              .where(inArray(entities.id, deleteEntityIds));
            if (documentIds.length) {
              await tx
                .delete(documents)
                .where(inArray(documents.id, documentIds));
            }
          }

          // 4) Delete ALL belongs_to_project edges for this project. (Edges whose
          //    source was a deleted pod-wide entity are already gone via step 3;
          //    this sweeps the rest — e.g. workspace-scoped members left behind.)
          await tx
            .delete(relations)
            .where(
              and(
                eq(relations.type, BELONGS_TO_PROJECT),
                eq(relations.targetEntityId, id)
              )
            );

          // 5) Delete the project row, and its links to its parent and its
          //    sub-projects (which stay, with no parent).
          const parentLinks = await removeProjectParentLinks(tx, id, {
            userId,
          });
          await tx.delete(projects).where(eq(projects.id, id));

          // 6) The de-index facts of what was removed, owed with the deletes
          //    (durable events W-d2) in ONE batched outbox insert (each is its
          //    own subject): pod-wide rows, so no workspace.
          const owed = await oweEvents(tx, [
            ...deleteEntityIds.map((eid): OwedFact => ({
              subjectType: "entity",
              action: "delete",
              subjectId: eid,
              userId,
              workspaceId: null,
              data: {},
              delivery: "full",
            })),
            ...documentIds.map((did): OwedFact => ({
              subjectType: "document",
              action: "delete",
              subjectId: did,
              userId,
              workspaceId: null,
              data: {},
              delivery: "full",
            })),
          ]);

          return {
            owed,
            parentLinks,
            deleteEntityIds,
            documentIds,
            storageKeys,
            // Steps 3 + 4 remove every belongs_to_project edge of this project.
            relationsDeleted: ownLinks,
          };
        });

        // Post-commit, best-effort cleanup of out-of-DB state (pod-wide → null ws).
        let blobsDeleted = 0;
        for (const key of result.storageKeys) {
          try {
            await storage.delete(key);
            blobsDeleted++;
          } catch (err) {
            logger.warn(
              { err, key },
              "Project purge: MinIO blob delete failed"
            );
          }
        }
        // De-index the removed rows: the owed facts' delivery (never throws).
        await dispatchOwed(result.owed);
        await result.parentLinks.afterCommit();

        logger.warn(
          {
            projectId: id,
            purgedBy: userId,
            podWideEntities: result.deleteEntityIds.length,
            relations: result.relationsDeleted,
            blobs: blobsDeleted,
          },
          "Project HARD-PURGED via Hub Protocol"
        );

        return c.json({
          purged: true,
          projectId: id,
          podWideEntitiesDeleted: result.deleteEntityIds.length,
          relationsDeleted: result.relationsDeleted,
        });
      } catch (err) {
        logger.error(
          { err, userId, projectId: id },
          "POST /projects/:id/purge failed"
        );
        return c.json(
          { error: "Failed to purge project" },
          httpStatusForTrpcError(err) as never
        );
      }
    }
  );

  // Get a single project
  app.get("/projects/:id", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    const userId = c.get("userId");
    const id = requireUuidParam(c, "id");
    if (id instanceof Response) return id;

    const row = await db.query.projects.findFirst({
      where: and(
        eq(projects.id, id),
        ownerPrivateVisibleWhere(projects.workspaceId, projects.userId, userId)!
      ),
    });

    if (!row) return c.json({ error: "Project not found" }, 404);
    const usedWorkspaceIds =
      (await listWorkspacesUsedByProjects(db, [row.id], userId)).get(row.id) ??
      [];
    const usedWorkspaces = await hydrateUsedWorkspaces(
      db,
      usedWorkspaceIds,
      userId
    );
    const family = (await readProjectFamilies([row.id], userId)).get(row.id);
    return c.json({
      ...row,
      // Parent and sub-projects, each only when the reader can see it.
      parent: family?.parent ?? null,
      children: family?.children ?? [],
      // Additive INDEX: workspaces this project uses. Not an ACL.
      usedWorkspaceIds,
      usedWorkspaces,
      // Parity with tRPC `projects.get`: `?include=pillars` adds `mainGoal`,
      // `pillars`, `rootHealth` (a failed part is `{ status: "unavailable" }`).
      ...((c.req.query("include") ?? "").split(",").includes("pillars")
        ? await readProjectPillarFields(userId, row.id)
        : {}),
    });
  });

  /**
   * POST /projects/:id/to-suite-template
   *
   * Serialize a LIVE project into a suite `PackageDefinition`: walk the
   * project's uses→workspace edges, reverse-serialize each workspace via
   * `workspaceToPackageDefinition` (lossy — same drop-list as
   * `/workspaces/:id/to-template`), then compose ONE suite package
   * (`tags` include `suite`, `dependencies` `require` each slug, embedded
   * playbooks). Read-only; gated on project visibility.
   *
   * Literal suffix (`/:id/to-suite-template`) so it never collides with a
   * bare `/:id` catch-all.
   */
  app.post("/projects/:id/to-suite-template", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    const userId = c.get("userId") as string;
    const projectId = requireUuidParam(c, "id");
    if (projectId instanceof Response) return projectId;

    try {
      const { projectToSuitePackageDefinition } =
        await import("../../../services/project-to-suite-package-definition.js");
      const result = await projectToSuitePackageDefinition({
        projectId,
        userId,
      });
      return c.json(
        {
          projectId: result.projectId,
          projectName: result.projectName,
          workspaceIds: result.workspaceIds,
          requiredSlugs: result.requiredSlugs,
          definition: result.definition,
          /** Full workspace packages — publish these before the suite. */
          constituents: result.constituents,
        },
        200
      );
    } catch (err) {
      const message = (err as Error).message;
      const notFound =
        /not found or not visible/i.test(message) ||
        /uses no workspaces/i.test(message);
      logger.error(
        { err, userId, projectId },
        "POST /projects/:id/to-suite-template failed"
      );
      return c.json(
        {
          error: notFound
            ? message
            : "Failed to serialize project to suite template",
          detail: message,
        },
        notFound ? 404 : 500
      );
    }
  });

  // Create a project
  app.post("/projects", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const userId = c.get("userId");
    const parsedBody = CreateProjectSchema.safeParse(
      await c.req.json().catch(() => null)
    );
    if (!parsedBody.success) {
      return c.json(
        { error: `Invalid body: ${parsedBody.error.message}` },
        400
      );
    }
    const body = parsedBody.data;
    const agentUserId = c.get("agentUserId") as string | undefined;
    // Item 3 Part 3: positively pin a bound service key to its workspace.
    // A mismatching bound key throws FORBIDDEN → surface 403 (this handler has
    // no outer try/catch, so map it here). The explicit home and every used
    // space are pinned the same way: a bound key cannot reach past its space.
    let workspaceId: string | null | undefined;
    let homeWorkspaceId: string | undefined;
    let usedWorkspaceIds: string[] | undefined;
    try {
      workspaceId = getConfinedWorkspace(c, body.workspaceId);
      homeWorkspaceId = body.homeWorkspaceId
        ? (getConfinedWorkspace(c, body.homeWorkspaceId) ?? undefined)
        : undefined;
      usedWorkspaceIds = body.usedWorkspaceIds?.map(
        (id) => getConfinedWorkspace(c, id) as string
      );
    } catch (err) {
      if ((err as { code?: unknown })?.code === "FORBIDDEN")
        return c.json(
          { error: err instanceof Error ? err.message : "Forbidden" },
          403
        );
      throw err;
    }

    // The ONE governed create path, shared with tRPC `projects.create` (W5c):
    // subject pre-check, agent guardrails, governance, insert, subject bind,
    // audit and side effects. This door used to re-implement the first three
    // and skip the rest, so a CLI/Raycast project emitted no create events.
    let outcome: CreateProjectGovernedOutcome;
    try {
      outcome = await createProjectGoverned({
        userId,
        agentUserId,
        workspaceId: workspaceId ?? null,
        door: "hub-rest",
        name: body.name,
        description: body.description,
        status: body.status,
        phase: body.phase,
        targetDate: body.targetDate,
        subjectEntityId: body.subjectEntityId,
        settings: body.settings,
        metadata: body.metadata,
        colorSlot: body.colorSlot,
        icon: body.icon,
        homeWorkspaceId,
        usedWorkspaceIds,
        parentProjectId: body.parentProjectId,
        evidenceEntityIds: body.evidenceEntityIds,
      });
    } catch (err) {
      const status = httpStatusForTrpcError(err);
      if (status === 500) throw err;
      return c.json({ error: (err as Error).message }, status);
    }

    if (outcome.status === "deduped") {
      return c.json(
        {
          status: "deduped",
          existing: true,
          projectId: outcome.projectId,
          reusedProjectId: outcome.reusedProjectId,
          name: outcome.name,
        },
        200
      );
    }
    if (outcome.status === "proposed") {
      return jsonGoverned(c, {
        status: "proposed",
        proposalId: outcome.proposalId,
        ...(outcome.reviewPath ? { reviewPath: outcome.reviewPath } : {}),
        ...(outcome.reviewUrl ? { reviewUrl: outcome.reviewUrl } : {}),
        ...(outcome.duplicateCheck
          ? { duplicateCheck: outcome.duplicateCheck }
          : {}),
        ...placeDoubleReply(outcome.doubles),
      });
    }

    // Wire shape unchanged: the created row (callers read `id`), plus
    // `subjectBound` / `usedWorkspaces` only when requested.
    return c.json(
      {
        ...outcome.row,
        ...placeDoubleReply(outcome.doubles),
        ...(outcome.subjectBound !== undefined
          ? { subjectBound: outcome.subjectBound }
          : {}),
        ...(outcome.usedWorkspaces
          ? { usedWorkspaces: outcome.usedWorkspaces }
          : {}),
      },
      201
    );
  });

  // Update a project
  app.patch("/projects/:id", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const userId = c.get("userId");
    const id = requireUuidParam(c, "id");
    if (id instanceof Response) return id;
    const parsed = UpdateProjectSchema.safeParse(
      await c.req.json().catch(() => null)
    );
    if (!parsed.success) {
      return c.json({ error: `Invalid body: ${parsed.error.message}` }, 400);
    }
    const { reasoning, ...patch } = parsed.data;

    // The ONE governed update (`services/projects/update-project.ts`), shared
    // with tRPC `projects.update`: same floor, same gate payload, same audit +
    // side effects. Errors map by code — a 500 is never re-labelled "not found".
    try {
      const outcome = await updateProjectGoverned({
        id,
        userId,
        agentUserId: c.get("agentUserId") as string | undefined,
        reasoning,
        ...patch,
      });
      if (outcome.status === "proposed") {
        return jsonGoverned(c, outcome);
      }
      return c.json(outcome.row);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  // Delete a project
  app.delete(
    "/projects/:id",
    hubDoor({
      class: "governed",
      act: "record.delete",
      target: { on: "row", table: "projects", field: "id" },
    }),
    async (c) => {
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
        return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
      }
      const userId = c.get("userId");
      const id = requireUuidParam(c, "id");
      if (id instanceof Response) return id;

      // The ONE governed delete (`services/projects/delete-project.ts`), shared
      // with tRPC `projects.delete`: visibility floor first (a foreign id is 404
      // before governance), then the gate on the PROJECT's workspace, then the
      // write + audit + side effects. This door used to give the gate no
      // workspace and delete by id alone — any write key deleted any project.
      try {
        const outcome = await deleteProjectGoverned({
          id,
          userId,
          agentUserId: c.get("agentUserId") as string | undefined,
        });
        if (outcome.status === "proposed") return jsonGoverned(c, outcome);
        return c.json({ status: "deleted" });
      } catch (err) {
        return c.json(
          { error: err instanceof Error ? err.message : "Unknown error" },
          httpStatusForTrpcError(err) as never
        );
      }
    }
  );
}
