/**
 * The database reads of `palette.route` (`palette-route.ts` chooses with
 * them): the caller's in-flight sessions in the lens, and which of them are
 * linked to the page's anchor. Apart from the choice so that a test of the
 * choice loads no database.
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
  or,
} from "@synap/database";
import { IN_FLIGHT_SESSION_STATUSES } from "@synap-core/types/focus-sessions";
import { TRPCError } from "@trpc/server";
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

/** The default reads: the real database, as the access rule says. */
export const defaultPaletteRouteDeps: PaletteRouteDeps = {
  async sessions(principal, scope, cap) {
    const lens =
      scope.kind === "space"
        ? scope.workspaceId
        : scope.kind === "project"
          ? scope.lens
          : null;
    if (lens) {
      // As the palette's find door: a space the caller cannot read is refused.
      const { canRead, userPrincipal } = await import("../../access/door.js");
      if (
        !(await canRead(userPrincipal(principal.userId), { workspace: lens }))
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "No access to this space.",
        });
      }
    }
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
  async linked(sessionIds, anchor) {
    if (sessionIds.length === 0) return new Set();
    const kind = anchor.kind as (typeof links.$inferSelect)["toType"];
    const ids = [...sessionIds];
    const rows = await db
      .select({
        fromType: links.fromType,
        fromId: links.fromId,
        toId: links.toId,
      })
      .from(links)
      .where(
        and(
          liveLinkWhere(),
          or(
            and(
              eq(links.fromType, "session"),
              inArray(links.fromId, ids),
              eq(links.toType, kind),
              eq(links.toId, anchor.id)
            ),
            and(
              eq(links.fromType, kind),
              eq(links.fromId, anchor.id),
              eq(links.toType, "session"),
              inArray(links.toId, ids)
            )
          )
        )
      );
    return new Set(
      rows.map((r) => (r.fromType === "session" ? r.fromId : r.toId))
    );
  },
};
