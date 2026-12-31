import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  UserResourceStateRepository,
  and,
  db,
  documents,
  entities,
  focusSessions,
  playbooks,
  projectTracks,
  projects,
  eq,
  inArray,
  isNull,
  views,
} from "@synap/database";
import { protectedProcedure, router } from "../trpc.js";
// The barrel: importing it registers the visibility rules `scopedDb` reads.
import { AccessContext, scopedDb } from "../access/index.js";
import { getUserAccessibleWorkspaceIds } from "./hub-protocol/rest/_shared.js";
import { accessScopeWhere } from "../utils/project-scope.js";
import { viewReadableWhere } from "../utils/view-visibility.js";

const resourceTypeSchema = z.enum(["entity", "view"]);
const semanticSizeSchema = z.enum(["small", "medium", "large"]);

const resourceIdentitySchema = z.object({
  resourceId: z.string().uuid(),
  resourceType: resourceTypeSchema,
});

/**
 * What an OPEN is recorded for: every object with a page a person returns to.
 * Wider than the pin/star/size state above, which stays entity and view.
 */
const openedResourceSchema = z.object({
  resourceId: z.string().uuid(),
  resourceType: z.enum([
    "entity",
    "view",
    "document",
    "session",
    "track",
    "project",
    "workspace",
    "playbook",
  ]),
});
type OpenedType = z.infer<typeof openedResourceSchema>["resourceType"];

/** May this person see the object they say they opened? Unseen: NOT_FOUND. */
async function assertOpenedVisible(
  userId: string,
  id: string,
  type: OpenedType
): Promise<void> {
  if (type === "entity" || type === "view") {
    return assertResourceVisible(userId, id, type);
  }
  const scoped = scopedDb(AccessContext.operator({ userId }));
  const only = { columns: { id: true } } as const;
  let visible: boolean;
  switch (type) {
    case "document":
      visible = !!(await scoped.findFirst(documents, {
        where: eq(documents.id, id),
        ...only,
      }));
      break;
    case "session":
      visible = !!(await scoped.findFirst(focusSessions, {
        where: eq(focusSessions.id, id),
        ...only,
      }));
      break;
    case "track":
      visible = !!(await scoped.findFirst(projectTracks, {
        where: eq(projectTracks.id, id),
        ...only,
      }));
      break;
    case "project":
      visible = !!(await scoped.findFirst(projects, {
        where: eq(projects.id, id),
        ...only,
      }));
      break;
    case "playbook":
      visible = !!(await scoped.findFirst(playbooks, {
        where: eq(playbooks.id, id),
        ...only,
      }));
      break;
    case "workspace":
      visible = (await getUserAccessibleWorkspaceIds(userId)).includes(id);
      break;
  }
  if (!visible) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Resource not found" });
  }
}

function entityVisibleWhere(userId: string) {
  return accessScopeWhere({
    workspaceIdColumn: entities.workspaceId,
    entityIdColumn: entities.id,
    ownerColumn: entities.userId,
    userId,
  });
}

/** The ONE view read predicate (utils/view-visibility.ts), no lens. */
function viewVisibleWhere(userId: string) {
  return viewReadableWhere(userId, undefined);
}

async function assertResourceVisible(
  userId: string,
  resourceId: string,
  resourceType: "entity" | "view"
): Promise<void> {
  const resource =
    resourceType === "entity"
      ? await db.query.entities.findFirst({
          where: and(
            eq(entities.id, resourceId),
            isNull(entities.deletedAt),
            entityVisibleWhere(userId)
          ),
          columns: { id: true },
        })
      : await db.query.views.findFirst({
          where: and(eq(views.id, resourceId), viewVisibleWhere(userId)),
          columns: { id: true },
        });

  if (!resource) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Resource not found",
    });
  }
}

async function filterVisibleResources(
  userId: string,
  resources: readonly z.infer<typeof resourceIdentitySchema>[]
): Promise<z.infer<typeof resourceIdentitySchema>[]> {
  const entityIds = Array.from(
    new Set(
      resources
        .filter((resource) => resource.resourceType === "entity")
        .map((resource) => resource.resourceId)
    )
  );
  const viewIds = Array.from(
    new Set(
      resources
        .filter((resource) => resource.resourceType === "view")
        .map((resource) => resource.resourceId)
    )
  );
  const [visibleEntities, visibleViews] = await Promise.all([
    entityIds.length === 0
      ? Promise.resolve([])
      : db
          .select({ id: entities.id })
          .from(entities)
          .where(
            and(
              inArray(entities.id, entityIds),
              isNull(entities.deletedAt),
              entityVisibleWhere(userId)
            )
          ),
    viewIds.length === 0
      ? Promise.resolve([])
      : db
          .select({ id: views.id })
          .from(views)
          .where(and(inArray(views.id, viewIds), viewVisibleWhere(userId))),
  ]);
  const visible = new Set([
    ...visibleEntities.map((resource) => `entity:${resource.id}`),
    ...visibleViews.map((resource) => `view:${resource.id}`),
  ]);
  return resources.filter((resource) =>
    visible.has(`${resource.resourceType}:${resource.resourceId}`)
  );
}

export const resourceStateRouter = router({
  list: protectedProcedure
    .input(
      z.object({
        resources: z.array(resourceIdentitySchema).max(5000),
      })
    )
    .query(async ({ input, ctx }) => {
      const visibleResources = await filterVisibleResources(
        ctx.userId,
        input.resources
      );
      const repository = new UserResourceStateRepository(db);
      const states = await repository.getMany(ctx.userId, visibleResources);
      return { states };
    }),

  get: protectedProcedure
    .input(resourceIdentitySchema)
    .query(async ({ input, ctx }) => {
      await assertResourceVisible(
        ctx.userId,
        input.resourceId,
        input.resourceType
      );
      const repository = new UserResourceStateRepository(db);
      const state = await repository.get(
        ctx.userId,
        input.resourceId,
        input.resourceType
      );
      return { state: state ?? null };
    }),

  set: protectedProcedure
    .input(
      resourceIdentitySchema
        .extend({
          pinned: z.boolean().optional(),
          starred: z.boolean().optional(),
          semanticSize: semanticSizeSchema.nullable().optional(),
        })
        .refine(
          (input) =>
            input.pinned !== undefined ||
            input.starred !== undefined ||
            input.semanticSize !== undefined,
          { message: "At least one state field is required" }
        )
    )
    .mutation(async ({ input, ctx }) => {
      await assertResourceVisible(
        ctx.userId,
        input.resourceId,
        input.resourceType
      );
      const repository = new UserResourceStateRepository(db);
      const state = await repository.update(
        ctx.userId,
        input.resourceId,
        input.resourceType,
        {
          ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
          ...(input.starred !== undefined ? { starred: input.starred } : {}),
          ...(input.semanticSize !== undefined
            ? { semanticSize: input.semanticSize }
            : {}),
        }
      );
      return { state };
    }),

  open: protectedProcedure
    .input(openedResourceSchema)
    .mutation(async ({ input, ctx }) => {
      await assertOpenedVisible(
        ctx.userId,
        input.resourceId,
        input.resourceType
      );
      const repository = new UserResourceStateRepository(db);
      const state = await repository.recordOpen(
        ctx.userId,
        input.resourceId,
        input.resourceType
      );
      return { state };
    }),
});
