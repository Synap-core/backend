/**
 * ProjectResolutionService — the "which PROJECT does this land in?" door, the
 * cross-cutting SIBLING of `WorkspaceResolutionService`. Kept beside it in
 * @synap/database (not @synap/api) for the same reason: @synap/jobs (the
 * materializer) can't import @synap/api, so every producer — api handlers, jobs
 * workers — must reach the SAME placement logic.
 *
 * WHY THIS DOOR EXISTS — the security law it enforces:
 * `belongs_to_project` WIDENS access. `accessScopeWhere` (api/utils/project-scope)
 * unions project-member exposure ACROSS workspaces, so filing an entity into a
 * project exposes it to every member of that project, in every workspace. An
 * AI-GUESSED project must therefore NEVER be auto-linked. This resolver returns
 * ONLY a DETERMINISTIC placement derived from real context (an explicit pin, a
 * bound session/channel, or the actual `belongs_to_project` edges of the entities
 * this one is being created alongside). It has NO AI rung: the AI's project
 * suggestion is handled by the CALLER as a propose/advisory chip, never routed
 * through here into an auto-link.
 *
 * ORTHOGONAL to workspace: this is deliberately a separate service, never a rung
 * of `resolveWorkspacePlacement` (whose contract explicitly excludes `projectId`
 * — "never derive a workspace from a project", and vice-versa).
 *
 * RESOLUTION ≠ WRITE: this only RESOLVES. The one write door stays
 * `linkEntityToProject` (utils/entity-project-membership) — the caller stamps the
 * membership edge with whatever this returns.
 *
 * The ladder (first definitive rung wins; no AI rung):
 *   1. Explicit    — the caller passed a project (a pinned lens / surface override).
 *   2. Session     — the active focus session's `projectId`. (uuid-shape guarded)
 *   3. Channel     — the bound channel's `projectId`. (uuid-shape guarded)
 * 3.5. Focus       — the acting agent's DECLARED sticky project focus
 *                    (`agentMetadata.focusProjectId`, set by
 *                    `synap_set_project_focus`). See the rung's own comment for
 *                    why it sits exactly here.
 *   4. Relational  — the MAJORITY project among the `belongs_to_project` edges of
 *                    the entities this one is being linked/related to IN THE SAME
 *                    batch. One bounded hop only — never a wider graph walk. A tie
 *                    (no strict majority) yields NO placement (honest abstain).
 */

import { and, eq, inArray } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { channels, focusSessions, relations } from "../schema/index.js";
import type * as schema from "../schema/index.js";
import { BELONGS_TO_PROJECT } from "../utils/entity-project-membership.js";
import { getProjectMembership } from "../utils/permissions.js";
import {
  isDerivedSession,
  type SessionSource,
} from "../utils/request-write-context.js";
import { isUuid } from "@synap-core/types/property-render";

/**
 * The resolver runs on the CALLER'S executor so that a row minted earlier in the
 * SAME transaction (a focus session, a channel) is visible to its lookups. A
 * read on a different connection would miss it and silently resolve NONE. So
 * this accepts a `db` handle OR a transaction handle — the same surface.
 */
type BaseDb = PostgresJsDatabase<typeof schema>;
type Db = BaseDb | Parameters<Parameters<BaseDb["transaction"]>[0]>[0];

/**
 * 3.5 is deliberately fractional: the declared-focus rung was inserted BETWEEN
 * the channel and relational rungs, and renumbering 4 → 5 would silently move
 * every existing assertion and telemetry value that already means "relational
 * gravity".
 */
export type ProjectResolutionRung = 1 | 2 | 3 | 3.5 | 4;

export interface ProjectPlacement {
  /** The resolved project TABLE id, or `null` when no deterministic context. */
  projectId: string | null;
  /** Which rung decided, or `null` when nothing resolved. */
  rung: ProjectResolutionRung | null;
  /** Code-generated, auditable reason. */
  reason: string;
}

export interface ResolveProjectPlacementInput {
  /**
   * The acting human. OPTIONAL (the proposal-insert door has none to hand).
   * Rung 2 reads it: a session someone else owns places a write into its
   * project only when this actor is a member of that project.
   */
  userId?: string;
  /** Rung 1 — a deliberate project pin (active lens / surface override). */
  explicitProjectId?: string | null;
  /** Rung 2 — the active focus session; its `projectId` is consulted. */
  sessionId?: string | null;
  /** How `sessionId` was arrived at — see `SessionSource` / `isDerivedSession`. */
  sessionSource?: SessionSource;
  /** That session when the caller already read it (a page of rows). */
  session?: { projectId: string | null; userId: string | null } | null;
  /** Rung 3 — a bound channel; its `projectId` is consulted. */
  channelId?: string | null;
  /**
   * Rung 3.5 — the acting agent's DECLARED sticky project focus, read live from
   * `agentMetadata.focusProjectId`. The CALLER reads it and passes the value;
   * this resolver never reaches for an ambient identity of its own.
   *
   * DECLARATION, NOT INFERENCE: this value can only have been written by an
   * explicit `synap_set_project_focus` call whose target was verified to exist
   * and be visible at set time. Nothing may pass an AI-derived project here —
   * `belongs_to_project` widens access, which is why this ladder has no AI rung
   * and no default.
   */
  focusProjectId?: string | null;
  /**
   * Rung 4 — the entities THIS one is being linked/related to in the SAME
   * create/capture batch. Their existing `belongs_to_project` edges provide
   * relational gravity. Bounded to exactly these ids — no wider graph walk.
   */
  relatedEntityIds?: string[];
  /**
   * Only rung 1 counts: the write files into a project only when its caller
   * named one. An import (a vault, a folder) is a person's material, not the
   * work of the session or agent that ran it: the session's, channel's or
   * focus's project is never stamped on what it brought in (dogfood 15 Dec
   * 2026: 79 vault records filed into the importing agent's project).
   */
  explicitOnly?: boolean;
}

const NONE: ProjectPlacement = {
  projectId: null,
  rung: null,
  reason: "no deterministic project context",
};

/**
 * Resolve the DETERMINISTIC project placement for a piece of data — the one door.
 * Returns `{ projectId: null, rung: null }` when no real context pins a project;
 * the caller must NOT invent one (an AI suggestion is the caller's advisory lane,
 * never an auto-link).
 *
 * @param db  Schema-typed database handle (the caller's, so it shares the txn).
 */
export async function resolveProjectPlacement(
  db: Db,
  input: ResolveProjectPlacementInput
): Promise<ProjectPlacement> {
  // ── Rung 1 — explicit / deliberate pin (a project has no "pod-wide null", so a
  // nullish value simply means "not provided" and falls through). ──
  if (input.explicitProjectId) {
    return {
      projectId: input.explicitProjectId,
      rung: 1,
      reason: "explicit project supplied by the caller",
    };
  }

  if (input.explicitOnly) {
    return {
      projectId: null,
      rung: null,
      reason: "files into a project only when the caller names one",
    };
  }

  // ── Rung 2 — the active focus session's project. ──
  // SHAPE-GUARDED (`isUuid`): Postgres `uuid` accepts only that shape, and
  // several doors take `sessionId` / `channelId` straight off a request body.
  // A body-supplied non-uuid is excluded BEFORE the query, not caught after it
  // — inside a transaction a 22P02 has already aborted the tx by the time a
  // catch could run, and a malformed id must cost the project LENS, never the
  // write it was being resolved for.
  // A derived session is skipped (A1, see `isDerivedSession`): a guess falls
  // through to the non-guess rungs — channel, declared focus, relational.
  if (
    input.sessionId &&
    !isDerivedSession(input.sessionId, input.sessionSource) &&
    isUuid(input.sessionId)
  ) {
    const session =
      input.session !== undefined
        ? input.session
        : await db.query.focusSessions.findFirst({
            where: eq(focusSessions.id, input.sessionId),
            columns: { projectId: true, userId: true },
          });
    // A session someone ELSE owns (a member of its shared room names it, and
    // its rule holds their writes) gives the RULE only, never the PLACEMENT:
    // filing into its project would expose the member's record to that
    // project's people. It places only when the actor is a member of the
    // project. Unknown actor (`userId` absent): unchanged, the caller has
    // none to give.
    const actor = input.userId;
    const placesHere =
      !!session?.projectId &&
      (!actor ||
        !session.userId ||
        session.userId === actor ||
        (await getProjectMembership(db, [session.projectId], actor)) !== null);
    if (session?.projectId && placesHere) {
      return {
        projectId: session.projectId,
        rung: 2,
        reason: "active focus session is scoped to this project",
      };
    }
  }

  // ── Rung 3 — the bound channel's project. ──
  // Same shape guard as rung 2, and for the same reason.
  if (input.channelId && isUuid(input.channelId)) {
    const channel = await db.query.channels.findFirst({
      where: eq(channels.id, input.channelId),
      columns: { projectId: true },
    });
    if (channel?.projectId) {
      return {
        projectId: channel.projectId,
        rung: 3,
        reason: "channel is bound to this project",
      };
    }
  }

  // ── Rung 3.5 — the acting agent's DECLARED sticky project focus. ──
  //
  // WHY BELOW RUNG 1: an explicit per-call `projectId` IS rung 1's meaning — a
  // deliberate pin on THIS write must always beat a standing default, exactly
  // as an explicit workspaceId beats `agentMetadata.focusWorkspaceId`.
  //
  // WHY BELOW RUNGS 2 AND 3 (the real judgement call): a focus session and a
  // bound channel are bindings on THIS unit of work — someone scoped that
  // container to that project when they opened it. A focus is ambient and
  // sticky: it outlives the task it was set for, so it is the value most likely
  // to be STALE. When a standing default and a container binding disagree, the
  // narrower, more recent, work-specific one is the honest answer. (This also
  // fails safe: `belongs_to_project` widens access, so on conflict we prefer
  // the project the caller bound this specific work to.)
  //
  // WHY ABOVE RUNG 4: rung 4 is an INFERENCE (the majority project among
  // neighbouring entities). A declaration must beat an inference — otherwise
  // saying "I am working on Apollo" would be overridden by who happens to be
  // linked in the batch, which is precisely the guessing this ladder refuses.
  //
  // And it is still NOT a default: with no focus declared we fall through, and
  // the ladder ends in NONE. Project placement abstains where workspace
  // placement defaults, because filing into a project GRANTS ACCESS.
  if (input.focusProjectId) {
    return {
      projectId: input.focusProjectId,
      rung: 3.5,
      reason: "the acting agent declared this project as its working focus",
    };
  }

  // ── Rung 4 — relational gravity: the MAJORITY project among the existing
  // `belongs_to_project` edges of the batch's related entities. One bounded hop.
  if (input.relatedEntityIds && input.relatedEntityIds.length > 0) {
    const rows = await db.query.relations.findMany({
      where: and(
        eq(relations.type, BELONGS_TO_PROJECT),
        inArray(relations.sourceEntityId, input.relatedEntityIds)
      ),
      columns: { targetEntityId: true },
    });
    const tally = new Map<string, number>();
    for (const r of rows) {
      if (!r.targetEntityId) continue;
      tally.set(r.targetEntityId, (tally.get(r.targetEntityId) ?? 0) + 1);
    }
    if (tally.size > 0) {
      let top: string | null = null;
      let topCount = 0;
      let tie = false;
      for (const [projectId, count] of tally) {
        if (count > topCount) {
          top = projectId;
          topCount = count;
          tie = false;
        } else if (count === topCount) {
          tie = true;
        }
      }
      // Only a STRICT majority pulls placement — a tie is an honest abstain.
      if (top && !tie) {
        return {
          projectId: top,
          rung: 4,
          reason:
            "the majority of related entities in this batch belong to this project",
        };
      }
    }
  }

  return NONE;
}
