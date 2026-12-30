/**
 * The database reads of `palette.route` (`palette-route.ts` chooses with
 * them): the caller's in-flight sessions in the lens, the caller's live goals
 * in the lens, and which of them are linked to the page's anchor. Apart from
 * the choice so that a test of the choice loads no database.
 */
import {
  db,
  and,
  desc,
  eq,
  focusSessions,
  inArray,
  links,
  liveLinkWhere,
  notInArray,
  or,
  projects,
  projectTracks,
} from "@synap/database";
import { IN_FLIGHT_SESSION_STATUSES } from "@synap-core/types/focus-sessions";
import { CLOSED_TRACK_STATUSES } from "@synap-core/types/units";
import { TRPCError } from "@trpc/server";
import { AccessContext } from "../../access/context.js";
import type { Principal } from "../../access/door.js";
import { grantReadPredicate } from "../../access/grant-read.js";
import { projectVisibleWhere } from "../../access/project-visibility.js";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import { objectInScopeWhere } from "../retrieval/object-scope.js";
import type { PaletteScope } from "../palette-search/palette-search.js";
import type { PaletteRouteDeps } from "./palette-route.js";

/** The spaces a lens reaches, for the space column; `null` = the whole floor. */
function lensSpaces(scope: PaletteScope): readonly string[] | null {
  switch (scope.kind) {
    case "pod":
      return null;
    case "space":
      return [scope.workspaceId];
    case "project":
      return scope.spaceIds;
  }
}

/**
 * As the palette's find door: a lens space the caller cannot read is refused,
 * by both reads, so neither names anything of it.
 */
async function assertLensReadable(
  principal: Principal,
  scope: PaletteScope
): Promise<void> {
  const lens =
    scope.kind === "space"
      ? scope.workspaceId
      : scope.kind === "project"
        ? scope.lens
        : null;
  if (!lens) return;
  const { canRead, userPrincipal } = await import("../../access/door.js");
  if (!(await canRead(userPrincipal(principal.userId), { workspace: lens }))) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "No access to this space.",
    });
  }
}

/** The default reads: the real database, as the access rule says. */
export const defaultPaletteRouteDeps: PaletteRouteDeps = {
  async sessions(principal, scope, cap) {
    await assertLensReadable(principal, scope);
    const spaces = lensSpaces(scope);
    // SESSION-KIND-LENS-EXEMPT: a narrow projection into route suggestions (title, status), no session row reaches a consumer, so there is no page for the kind or triage lenses.
    return db
      .select({
        id: focusSessions.id,
        title: focusSessions.title,
        goal: focusSessions.goal,
        status: focusSessions.status,
        workspaceId: focusSessions.workspaceId,
        projectId: focusSessions.projectId,
        subjectEntityId: focusSessions.subjectEntityId,
        trackId: focusSessions.trackId,
        updatedAt: focusSessions.updatedAt,
      })
      .from(focusSessions)
      .where(
        and(
          // THE session read rule: the palette's own session rows read it.
          sessionReadableWhere({ userId: principal.userId }),
          inArray(focusSessions.status, [...IN_FLIGHT_SESSION_STATUSES]),
          spaces
            ? objectInScopeWhere(
                { workspaceIds: spaces },
                focusSessions.workspaceId
              )
            : undefined
        )
      )
      .orderBy(desc(focusSessions.updatedAt), desc(focusSessions.id))
      .limit(cap);
  },
  async tracks(principal, scope, cap) {
    await assertLensReadable(principal, scope);
    const spaces = lensSpaces(scope);
    // The one goal read rule, as `find`'s goal rows read it
    // (`capabilities/find-objects.ts`): a goal is exactly as visible as its
    // project (the `project_tracks` VisibilityRule through its FK:
    // `projectVisibleWhere`), and the calling key's grant on both. A goal
    // the caller cannot read is not read at all, so never learned of here.
    // Closed goals (`CLOSED_TRACK_STATUSES`: done and dropped) are not live.
    return db
      .select({
        id: projectTracks.id,
        name: projectTracks.name,
        direction: projectTracks.direction,
        status: projectTracks.status,
        projectId: projectTracks.projectId,
        workspaceId: projects.workspaceId,
        updatedAt: projectTracks.updatedAt,
      })
      .from(projectTracks)
      .innerJoin(projects, eq(projects.id, projectTracks.projectId))
      .where(
        and(
          projectVisibleWhere(
            AccessContext.operator({ userId: principal.userId })
          ),
          grantReadPredicate(projectTracks),
          grantReadPredicate(projects),
          notInArray(projectTracks.status, [...CLOSED_TRACK_STATUSES]),
          spaces
            ? scope.kind === "project"
              ? // The lens' spaces, and the project's own goals (a project
                // with no home space still reads its own).
                or(
                  objectInScopeWhere(
                    { workspaceIds: spaces },
                    projects.workspaceId
                  ),
                  eq(projects.id, scope.projectId)
                )
              : objectInScopeWhere(
                  { workspaceIds: spaces },
                  projects.workspaceId
                )
            : undefined
        )
      )
      .orderBy(desc(projectTracks.updatedAt), desc(projectTracks.id))
      .limit(cap);
  },
  async linked({ sessionIds, trackIds }, anchor) {
    if (sessionIds.length === 0 && trackIds.length === 0) return new Set();
    const kind = anchor.kind as (typeof links.$inferSelect)["toType"];
    // One query for both: a session's id and a goal's id never meet (uuids),
    // so the ids that come back say which are linked.
    const ends = [
      { type: "session" as const, ids: [...sessionIds] },
      { type: "track" as const, ids: [...trackIds] },
    ].filter((e) => e.ids.length > 0);
    const rows = await db
      .select({
        fromType: links.fromType,
        fromId: links.fromId,
        toType: links.toType,
        toId: links.toId,
      })
      .from(links)
      .where(
        and(
          liveLinkWhere(),
          or(
            ...ends.flatMap((e) => [
              and(
                eq(links.fromType, e.type),
                inArray(links.fromId, e.ids),
                eq(links.toType, kind),
                eq(links.toId, anchor.id)
              ),
              and(
                eq(links.fromType, kind),
                eq(links.fromId, anchor.id),
                eq(links.toType, e.type),
                inArray(links.toId, e.ids)
              ),
            ])
          )
        )
      );
    const asked = new Set([...sessionIds, ...trackIds]);
    // The end that is not the anchor. An anchor that is itself asked about
    // (a goal's own page) is never "linked to itself".
    return new Set(
      rows.flatMap((r) =>
        [
          r.fromType === kind && r.fromId === anchor.id ? r.toId : r.fromId,
        ].filter((id) => asked.has(id) && id !== anchor.id)
      )
    );
  },
};
