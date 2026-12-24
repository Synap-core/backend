/**
 * The app, for one person on one space: the procedures a click reaches. The
 * trial's edits go through these, never straight to the rows.
 */
import { db } from "@synap/database";
import { automationsRouter } from "../../../../../packages/api/src/routers/automations.js";
import { entitiesRouter } from "../../../../../packages/api/src/routers/entities.js";
import { playbooksRouter } from "../../../../../packages/api/src/routers/playbooks.js";
import { profilePropertiesRouter } from "../../../../../packages/api/src/routers/profile-properties.js";
import { profilesRouter } from "../../../../../packages/api/src/routers/profiles.js";
import { propertyDefsRouter } from "../../../../../packages/api/src/routers/property-defs.js";
import { proposalsRouter } from "../../../../../packages/api/src/routers/proposals.js";
import { viewsRouter } from "../../../../../packages/api/src/routers/views.js";
import { workersRouter } from "../../../../../packages/api/src/routers/workers.js";
import { workspacesRouter } from "../../../../../packages/api/src/routers/workspaces.js";

export function appOf(userId: string, workspaceId: string) {
  const ctx = { db, authenticated: true, userId, workspaceId } as never;
  return {
    automations: automationsRouter.createCaller(ctx),
    entities: entitiesRouter.createCaller(ctx),
    playbooks: playbooksRouter.createCaller(ctx),
    profileProperties: profilePropertiesRouter.createCaller(ctx),
    profiles: profilesRouter.createCaller(ctx),
    propertyDefs: propertyDefsRouter.createCaller(ctx),
    proposals: proposalsRouter.createCaller(ctx),
    views: viewsRouter.createCaller(ctx),
    workers: workersRouter.createCaller(ctx),
    workspaces: workspacesRouter.createCaller(ctx),
  };
}
export type App = ReturnType<typeof appOf>;
