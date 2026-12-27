/**
 * AccessContext — the normalized identity an access decision is made against.
 *
 * Both API boundaries converge here, and ONLY here:
 *   - `AccessContext.operator(ctx)` — the operator/UI surface (tRPC, Kratos cookie)
 *   - `AccessContext.agent(ctx)`    — the AI surface (Hub Protocol, agent API key)
 *
 * The constructor is private, so an AccessContext can only be minted by one of
 * the two boundary factories after they've read an *authenticated* context.
 *
 * Design intent (the separation rule): the visibility + governance DECISION is
 * identity-agnostic and shared; the two factories are the only overlap between
 * the UI and AI surfaces and they merely *normalize* each boundary's already-
 * authenticated context into one object. They do NOT merge the two auth
 * mechanisms (cookie vs API key) — those stay entirely separate upstream.
 *
 * SCOPE: the read path (ScopedDb) consumes only `userId` — operator and agent
 * are scoped identically (workspaces are lenses; filter by user). The `actor` /
 * `agentUserId` discriminator now carries the identity slice of a WRITE, too:
 * the AI write gate stamps it — plus the per-request `RequestProvenance` slice
 * (see the bottom of this file) — into an immutable `WriteEnvelope` ONCE at the
 * gate boundary and threads THAT, not ten hand-spread fields, into
 * `createProposal`. That is what closes the agentUserId-drop class: attribution
 * can no longer be forgotten at a call-site spread because there is no per-door
 * spread left to forget.
 *
 * Delegated hub reads already resolve `actor:"agent"` correctly:
 * `createHubProtocolCallerContext` stamps `agentUserId` onto the caller ctx and
 * `AccessContext.from(ctx)` consumes it.
 *
 * GUEST FLOOR (Sites W2). Who is a guest is decided in SQL, not on this object:
 * `podGuestWhere` / `podReaderWhere` (`@synap/database` utils/pod-membership.ts)
 * are inside the floor predicates themselves, so the ~265 call sites that pass a
 * bare userId are guest-correct without ever building an AccessContext. The
 * `audience()` accessor below evaluates the SAME predicates for JS-level
 * branching (e.g. refusing a door to a guest); the security floor does not
 * depend on it.
 *
 * ANONYMOUS: there is no anonymous AccessContext. Every factory throws without
 * a userId (null, undefined or ""), and an id that names no `users` row is not
 * a pod reader, so it reads nothing through the floors.
 */

import {
  db,
  drizzleSql,
  livePodMemberWhere,
  podGuestWhere,
  podPageRecipientWhere,
  podReaderWhere,
} from "@synap/database";
import { podMembers } from "@synap/database/schema";
import type { ExposureRelationType } from "../utils/project-scope.js";

export type Actor = "operator" | "agent";

/** Pod-level role held by a `pod_members` row. */
export type PodRole = "owner" | "admin" | "member";

/**
 * Who the caller is to this pod, from the floor's own predicates:
 *   - `"member"`: a pod reader (a participant, or a known non-guest user);
 *   - `"guest"`: `podGuestWhere` — a guest project role and no participation;
 *     or `podPageRecipientWhere` — sent a page by name, and nothing else;
 *   - `"unknown"`: neither — an id with no `users` row. Reads nothing.
 */
export type PodAudience = "member" | "guest" | "unknown";

/**
 * A scope-lens dimension: `undefined` = no narrowing (the user floor) · `null` =
 * globals-only · `"<id>"` = that one · `string[]` = that SET (OR/union; `[]` ==
 * `undefined`). Multi-valued so a caller can fetch across several workspaces or
 * projects in one request — the composable-fetch model.
 */
export type Lens = string | string[] | null | undefined;

export class AccessContext {
  private constructor(
    /** The human whose data is in scope (attribution owner on AI actions). */
    readonly userId: string,
    /** Set iff a confirmed AI agent is the actor; the agent's user id. */
    readonly agentUserId: string | undefined,
    /** "operator" (human/UI) or "agent" (AI/Hub Protocol). */
    readonly actor: Actor,
    /**
     * The active workspace LENS, or `undefined` for the pod-wide (user-wide)
     * view. The user floor is ALWAYS applied regardless; the lens only narrows
     * (see `workspaceLensWhere`). 3-state: `undefined` = all my workspaces +
     * globals · `null` = globals only · `"<id>"` = that workspace + globals.
     */
    readonly workspaceLens: Lens = undefined,
    /**
     * The active project LENS — the cross-cutting data scope, orthogonal to the
     * workspace lens. Same 3-state contract: `undefined` = no project narrowing
     * (all projects the user can access) · `"<projectEntityId>"` = narrow to
     * that project. Like the workspace lens, it ONLY narrows — it is intersected
     * with the user-access floor, so a stale/forged project id can never widen
     * access. Sourced from `X-Project-Id` / an explicit request param. The floor
     * itself already grants project members access (project-membership is the
     * third access source); this lens is the optional narrowing on top.
     * See `projectLensWhere` / the project-centric-scope design doc.
     */
    readonly projectLens: Lens = undefined,
    /**
     * OPTIONAL exposure-floor restriction — narrows the EXPOSURE branch of the
     * DATA-table access floor (`accessScopeWhere`) to a SUBSET of the exposure
     * whitelist (e.g. `["visible_to"]` for a portal guest: explicit-share
     * only, a `belongs_to_project` edge does NOT admit). `undefined` = the
     * full whitelist — every existing consumer unchanged. Unlike the lenses
     * this is part of the FLOOR: it can only REMOVE an access source, never
     * add one (subset-validated inside `accessScopeWhere`).
     */
    readonly exposureRelationTypes:
      readonly ExposureRelationType[] | undefined = undefined
  ) {}

  /** Operator/UI boundary — built from the tRPC context (Kratos cookie). */
  static operator(ctx: { userId?: string | null }): AccessContext {
    if (!ctx.userId) {
      throw new Error(
        "AccessContext.operator: called without an authenticated userId"
      );
    }
    return new AccessContext(ctx.userId, undefined, "operator");
  }

  /** AI boundary — built from the Hub Protocol context (agent API key). */
  static agent(ctx: {
    userId?: string | null;
    agentUserId?: string | null;
  }): AccessContext {
    if (!ctx.userId) {
      throw new Error(
        "AccessContext.agent: called without an authenticated userId"
      );
    }
    const agentUserId = ctx.agentUserId ?? undefined;
    // Mirror checkPermissionOrPropose: the AI-governance ladder only fires when
    // a confirmed agentUserId is present, so the actor is "agent" only then.
    return new AccessContext(
      ctx.userId,
      agentUserId,
      agentUserId ? "agent" : "operator"
    );
  }

  /**
   * Convergence point — pick the right factory from a request Context. This is
   * the ONE place the two boundaries meet: `isHubProtocol` is a hard,
   * non-spoofable flag set only by the agent-key auth middleware, so it cleanly
   * routes to the agent factory; everything else is an operator. Read scoping
   * is identical either way (both carry a userId).
   */
  static from(ctx: {
    userId?: string | null;
    agentUserId?: string | null;
    isHubProtocol?: boolean;
  }): AccessContext {
    return ctx.isHubProtocol
      ? AccessContext.agent(ctx)
      : AccessContext.operator(ctx);
  }

  /**
   * Return a copy narrowed to a workspace lens (from `X-Workspace-Id` / an
   * explicit request param). Opt-in: a context with no lens stays user-wide, so
   * existing scopedDb consumers are unchanged. Pass `undefined` for user-wide,
   * `null` for globals-only, a workspace id to narrow to it (+ globals).
   */
  withLens(workspaceLens: Lens): AccessContext {
    return new AccessContext(
      this.userId,
      this.agentUserId,
      this.actor,
      workspaceLens,
      this.projectLens,
      this.exposureRelationTypes
    );
  }

  /**
   * Return a copy narrowed to a project lens (from `X-Project-Id` / an explicit
   * request param). Orthogonal to `withLens`: both lenses compose (AND), each
   * only narrows, the user floor is always applied. Opt-in — a context with no
   * project lens stays project-wide, so existing consumers are unchanged. Pass
   * `undefined` for no project narrowing, a project entity id to narrow to it.
   */
  withProjectLens(projectLens: Lens): AccessContext {
    return new AccessContext(
      this.userId,
      this.agentUserId,
      this.actor,
      this.workspaceLens,
      projectLens,
      this.exposureRelationTypes
    );
  }

  /**
   * Return a copy whose DATA-table floor admits exposure ONLY through the
   * given relation types (a subset of `EXPOSURE_RELATION_TYPES`). Built for
   * portal-guest contexts (`visible_to`-only floors). Narrow-only by
   * construction; the subset is re-validated inside `accessScopeWhere`.
   */
  withExposureRelationTypes(
    exposureRelationTypes: readonly ExposureRelationType[]
  ): AccessContext {
    return new AccessContext(
      this.userId,
      this.agentUserId,
      this.actor,
      this.workspaceLens,
      this.projectLens,
      exposureRelationTypes
    );
  }

  /** True iff a confirmed agentUserId is present (NOT merely "came via hub"). */
  get isAgent(): boolean {
    return this.actor === "agent";
  }

  /**
   * Per-instance memoized pod-membership lookup. Resolved LAZILY rather than in
   * the (synchronous) `AccessContext.from` factory: a boolean field would force a
   * DB round-trip into every context construction and make the whole factory
   * async — a large, behavior-changing blast radius. Instead the one indexed
   * `pod_members` lookup fires at most once per AccessContext, only when a
   * consumer asks. Wave 1 has NO consumer (dormant plumbing); Wave 2's floor
   * uses the SQL predicate `podMemberWhere(userId)` directly, so this accessor is
   * for JS-level branching that wants `isPodMember` / `podRole`.
   */
  private podMembershipCache?: Promise<{
    isPodMember: boolean;
    podRole: PodRole | null;
  }>;

  /** Resolve (and memoize) whether this context's user is a pod member. */
  async podMembership(): Promise<{
    isPodMember: boolean;
    podRole: PodRole | null;
  }> {
    if (!this.podMembershipCache) {
      this.podMembershipCache = (async () => {
        const rows = await db
          .select({ podRole: podMembers.podRole })
          .from(podMembers)
          .where(livePodMemberWhere(this.userId))
          .limit(1);
        const row = rows[0];
        return {
          isPodMember: !!row,
          podRole: (row?.podRole as PodRole | undefined) ?? null,
        };
      })();
    }
    return this.podMembershipCache;
  }

  /** Convenience: `true` iff this context's user has a LIVE `pod_members` row. */
  async isPodMember(): Promise<boolean> {
    return (await this.podMembership()).isPodMember;
  }

  /** Convenience: this context's user's pod role, or `null` if not a member. */
  async podRole(): Promise<PodRole | null> {
    return (await this.podMembership()).podRole;
  }

  private audienceCache?: Promise<PodAudience>;

  /**
   * Resolve (and memoize) this caller's audience by evaluating the SAME SQL
   * predicates the floor embeds (`podGuestWhere`, `podReaderWhere`) — one
   * derivation, never a second JS re-statement. EMPTY ≠ FAILED: a failed read
   * throws (and is not memoized); it never reads as "member".
   */
  async audience(): Promise<PodAudience> {
    if (!this.audienceCache) {
      const userId = this.userId;
      this.audienceCache = (async (): Promise<PodAudience> => {
        const res: unknown = await db.execute(
          drizzleSql`SELECT (${podGuestWhere(userId)} OR ${podPageRecipientWhere(userId)}) AS "guest", ${podReaderWhere(userId)} AS "reader"`
        );
        // postgres-js returns the row array; PGlite returns `{ rows }`.
        const rows = Array.isArray(res)
          ? res
          : (res as { rows?: unknown[] } | null)?.rows;
        const row = rows?.[0] as { guest?: unknown; reader?: unknown };
        if (!row) {
          throw new Error("AccessContext.audience: the probe returned no row");
        }
        if (row.guest === true) return "guest";
        return row.reader === true ? "member" : "unknown";
      })().catch((err: unknown) => {
        this.audienceCache = undefined;
        throw err;
      });
    }
    return this.audienceCache;
  }
}

/**
 * THE single lens seam — derive a fully-lensed AccessContext from a request
 * context in ONE place, so routers stop hand-rolling
 * `AccessContext.from(ctx).withLens(ctx.workspaceId ?? null)` (and forgetting the
 * project lens). Picks the right boundary factory, then applies BOTH lenses:
 *
 *   - workspace lens ← `ctx.workspaceId` (`?? null`: an absent workspace =
 *     globals-only, the established CONFIG-table default these callers used).
 *   - project lens   ← `ctx.projectId` (`?? undefined`: an absent project = no
 *     project narrowing).
 *
 * Both only narrow within the user floor (see `withLens` / `withProjectLens`), so
 * this is purely a convenience seam — no widening.
 *
 * WHAT AN ABSENT WORKSPACE MEANS is the one thing this seam cannot guess, so it
 * is an EXPLICIT opt-in (`opts.workspacelessFloor`) rather than a silent default
 * flip. Since the browser boots at POD altitude (`clearActiveWorkspace()` on
 * first membership resolution) `ctx.workspaceId` is legitimately null on most
 * boot reads, and the two readings diverge sharply:
 *
 *   - `"globals"` (DEFAULT, unchanged) → lens `null`: pod-global config rows
 *     ONLY. Right for a reader whose workspace-less answer is genuinely "the
 *     substrate defaults", and for any load-for-authz.
 *   - `"user"` → lens `undefined`: the caller's FULL floor — every workspace
 *     they can see, plus globals. Right for a CONFIG/DATA listing that must
 *     still show the user their OWN rows at pod altitude, where `null` fails
 *     NARROW (a silently short list) instead of failing closed.
 *
 * `"user"` is NOT a widening past the floor: `workspaceLensWhere(undefined)`
 * IS `userVisibleWhere` — member/owner/pod-visible workspaces + globals.
 * Removing the lens removes a NARROWING, it never adds an access source.
 *
 * Deliberately kept opt-in per call site: flipping the default would widen every
 * caller at once — the mirror-image of the bug it fixes.
 */
export function accessFor(
  ctx: {
    userId?: string | null;
    agentUserId?: string | null;
    isHubProtocol?: boolean;
    workspaceId?: string | null;
    projectId?: string | null;
  },
  opts?: {
    /** What an ABSENT `ctx.workspaceId` means. Default `"globals"`. */
    workspacelessFloor?: "globals" | "user";
  }
): AccessContext {
  const workspaceLens =
    ctx.workspaceId ?? (opts?.workspacelessFloor === "user" ? undefined : null);
  return AccessContext.from(ctx)
    .withLens(workspaceLens)
    .withProjectLens(ctx.projectId ?? undefined);
}

/**
 * RequestProvenance — the immutable per-REQUEST provenance slice that rides
 * alongside the identity (AccessContext) through the AI write gate.
 *
 * Separation of concerns, three axes of a write:
 *   - WHO issued it  → `AccessContext` (userId / agentUserId / actor).
 *   - WHERE it came from (this slice) → the thread / session / message / command
 *     run / correlation / project lens that produced it — audit provenance, NOT
 *     authorization inputs. It must NOT change what governance decides.
 *   - WHAT it does   → subjectType / action / data — stay explicit gate args.
 *
 * Stamped ONCE at the gate boundary (see `makeRequestProvenance` +
 * `makeWriteEnvelope`) and never re-declared field-by-field again — that hand
 * re-threading between the stacked proposal doors is exactly where `agentUserId`
 * got silently dropped. Every field is optional: partial-provenance callers
 * (most non-MCP gate callers) simply omit what they don't have.
 */
export interface RequestProvenance {
  /** Audit-only provenance tag ("ai" | "intelligence" | "api" | …). */
  readonly source?: string;
  /** Correlation id linking the write to its `.requested` spine event. */
  readonly correlationId?: string;
  /** Concrete `.requested` event id when the caller already appended one. */
  readonly requestedEventId?: string;
  /** Chat thread that triggered the write. */
  readonly threadId?: string;
  /** Command run that generated the write. */
  readonly commandRunId?: string;
  /** Specific message that triggered the write. */
  readonly sourceMessageId?: string;
  /** Active focus session the write belongs to. */
  readonly sessionId?: string;
  /** Active project lens → `proposals.project_id` at materialize. */
  readonly projectId?: string | null;
}

/**
 * Mint a FROZEN `RequestProvenance`. `Object.freeze` is the runtime guarantee
 * behind the compile-time `readonly` fields: once stamped at the boundary the
 * slice cannot be mutated as it flows read-only through the write gate.
 */
export function makeRequestProvenance(
  fields: RequestProvenance
): RequestProvenance {
  return Object.freeze({
    source: fields.source,
    correlationId: fields.correlationId,
    requestedEventId: fields.requestedEventId,
    threadId: fields.threadId,
    commandRunId: fields.commandRunId,
    sourceMessageId: fields.sourceMessageId,
    sessionId: fields.sessionId,
    projectId: fields.projectId,
  });
}

/**
 * WriteEnvelope — the immutable attribution+provenance envelope stamped ONCE at
 * the write-gate boundary and threaded read-only into the proposal doors. It
 * pairs the normalized identity (`AccessContext`, already boundary-minted with a
 * private constructor) with the per-request `RequestProvenance` slice, so a door
 * READS `envelope.access.agentUserId` / `envelope.provenance.correlationId`
 * rather than re-declaring ten loose params it can forget to forward.
 */
export interface WriteEnvelope {
  readonly access: AccessContext;
  readonly provenance: RequestProvenance;
}

/** Mint a FROZEN `WriteEnvelope` from a boundary identity + provenance slice. */
export function makeWriteEnvelope(
  access: AccessContext,
  provenance: RequestProvenance
): WriteEnvelope {
  return Object.freeze({ access, provenance });
}
