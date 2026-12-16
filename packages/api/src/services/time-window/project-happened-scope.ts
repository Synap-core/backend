/**
 * What happened in a PROJECT (founder, 15 Dec 2026, ask "project-activity" on
 * session 9c36edea: "through the things filed in the project"): the activity
 * of the records filed into it and of its sessions. Nothing new is stored:
 * the project is resolved at READ time, so a record filed later brings its
 * whole past with it, and one taken out takes its past away.
 *
 * ONE resolution, reused, never a second resolver:
 *   records   `projectLensWhere(entities.id, P)` (the `belongs_to_project`
 *             lens `entities.list` and `entities.window` read), on the
 *             entity floor the dated window applies (`entityReadVisibleWhere`,
 *             `listableEntityWhere`);
 *   sessions  `focus_sessions.project_id = P`.
 * Both lists are read TOGETHER, each bounded ({@link EVENTS_SCOPE_MAX_IDS});
 * past the bound the answer says so (`truncated`), never cut silently. The
 * events read then takes them as ONE scope (`searchEvents({ scope })`, two
 * MATERIALIZED CTEs) under its own visibility floor: an id here never shows
 * an event the viewer could not already read.
 */

import {
  and,
  eq,
  getDb,
  isNull,
  listableEntityWhere,
  EVENTS_SCOPE_MAX_IDS,
  type EventsScope,
} from "@synap/database";
import { entities, focusSessions, projects } from "@synap/database/schema";
import type { SQL } from "drizzle-orm";
import type { AccessContext } from "../../access/index.js";
import { entityReadVisibleWhere } from "../../access/entity-read-floor.js";
import { projectVisibleWhere } from "../../access/project-visibility.js";
import { projectLensWhere } from "../../utils/project-scope.js";

/** The subject type a project's filed records are recorded under. */
export const PROJECT_SCOPE_SUBJECT_TYPES = ["entity"] as const;

export type ProjectHappenedScope =
  | { status: "ok"; scope: EventsScope; truncated: boolean }
  /** No project with that id the viewer may see. */
  | { status: "not_found" };

/**
 * The project's records and sessions as an events scope, for this viewer.
 * A failed read throws (never an empty scope).
 */
export async function resolveProjectHappenedScope(
  access: AccessContext,
  projectId: string
): Promise<ProjectHappenedScope> {
  const db = await getDb();
  const over = EVENTS_SCOPE_MAX_IDS + 1;
  const [project, records, sessions] = await Promise.all([
    db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), projectVisibleWhere(access)))
      .limit(1),
    db
      .select({ id: entities.id })
      .from(entities)
      .where(
        and(
          isNull(entities.deletedAt),
          listableEntityWhere({ projectLens: projectId }),
          entityReadVisibleWhere(access.userId) as SQL,
          projectLensWhere(entities.id, projectId)
        )
      )
      .limit(over),
    db
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(eq(focusSessions.projectId, projectId))
      .limit(over),
  ]);
  if (project.length === 0) return { status: "not_found" };
  const recordIds = records.map((r) => String(r.id));
  const sessionIds = sessions.map((s) => String(s.id));
  return {
    status: "ok",
    truncated:
      recordIds.length > EVENTS_SCOPE_MAX_IDS ||
      sessionIds.length > EVENTS_SCOPE_MAX_IDS,
    scope: {
      subjectIds: recordIds.slice(0, EVENTS_SCOPE_MAX_IDS),
      subjectTypes: [...PROJECT_SCOPE_SUBJECT_TYPES],
      // Its sessions: what was recorded inside them and what is about them.
      sessionIds: sessionIds.slice(0, EVENTS_SCOPE_MAX_IDS),
    },
  };
}
