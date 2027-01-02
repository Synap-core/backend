/**
 * Hub Protocol REST — links (the config/runtime graph; mirror of `relations`).
 *
 * `relations` is the entity-DATA graph; `links` is the config/runtime graph
 * (playbook · tool · skill · command · session · source) that can ALSO point at
 * entity data — the Option-3 bridge. This endpoint is the governed write door for
 * a knowledge↔config edge, e.g. `entity(knowledge) --about--> tool`.
 *
 * Governance: gated by `hub-protocol.write` scope + `checkPermissionOrPropose`
 * (mirrors `POST /relations`) — an agent write either applies or becomes a
 * reviewable proposal.
 */

import { z } from "@hono/zod-openapi";

import { ErrorSchema } from "./_codecs/_openapi.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  hasScope,
  logger,
  resolveActingContext,
  resolveActorId,
  type HubHono,
  httpStatusForTrpcError,
} from "./_shared.js";
import { jsonGoverned } from "../proposal-response.js";
import { requireOwnedSessionHandle } from "../_middleware/session.js";
import {
  createLink,
  getLinksFor,
} from "../../../services/links/links-service.js";
import {
  addSessionBlocker,
  RELEASE_DIFFERS_ERROR,
  validateSessionBlocker,
} from "../../../services/focus-sessions/session-blocked-by.js";
import { checkPermissionOrPropose } from "../../../utils/permission-check.js";
import { setProjectWorkspaceMembershipGoverned } from "../../../services/projects/project-workspace-membership.js";
import { stampAutoApprovedCreate } from "../../../services/proposals/stamp-materialized.js";
import type { LinkEndpointType, LinkType } from "@synap/playbooks";
import { checkLinkEndpointsVisible } from "./link-endpoint-visibility.js";
import { linkProposalTitle } from "../../../services/links/link-proposal-title.js";
import {
  DEPENDENCY_CYCLE_ERROR,
  governedDependencyLink,
} from "../../../services/links/dependency-links.js";
import {
  isWorkLinkType,
  parseReleaseOn,
  RELEASE_ON_KEY,
  RELEASE_ON_PROBLEM,
  type WorkLinkType,
} from "@synap-core/types/connections";

// Kept in sync with LinkEndpointType (packages/database/src/schema/links.ts).
// __tripwires__/links-endpoint-type-ssot.test.ts fails the build if this
// array ever drifts from the schema union again.
const LINK_ENDPOINT_TYPES = [
  "playbook",
  "tool",
  "skill",
  "command",
  "session",
  "source",
  "entity",
  "channel",
  "participant",
  "automation",
  "project",
  "secret",
  "capability",
  "agent",
  "workspace",
  "document",
  "track",
  "profile",
  "view",
  "cell_instance",
] as const;

/**
 * Endpoint types this door READS but never WRITES. A `document --produced-->
 * entity` edge asserts "this raw capture made that entity" — only the
 * materialization record (`stampMaterialized`) knows that, after checking the
 * document belongs to the receipt's owner. An agent-written one would be a
 * provenance claim nobody verified.
 */
const SYSTEM_WRITTEN_ENDPOINT_TYPES: ReadonlySet<string> = new Set([
  "document",
]);

/**
 * The SURFACE ends of an `attaches` edge. Nothing but an
 * attachment names them, and an attachment is written by the surfaces door
 * (`POST /surfaces/attach`), which floors both ends and files a
 * `surface/attach` proposal for an agent. Refused here for every link type.
 */
const SURFACE_ENDPOINT_TYPES: ReadonlySet<string> = new Set([
  "view",
  "cell_instance",
]);

/**
 * The link types an agent may WRITE over the Hub Protocol.
 *
 * This is the schema `LinkType` union MINUS members that nothing produces and
 * nothing reads — not an independent list. `__tripwires__/links-type-ssot.test.ts`
 * DERIVES both halves (the union from the schema, the live set from the
 * producers/readers in source) so this array cannot drift again in either
 * direction: land a producer and the tripwire demands the member here; delete
 * the last producer and it demands the member go.
 *
 * The four that were missing, and why three of them are now here:
 *   - `blocked_by`   — producer + reader in `session-blocked-by.ts`. Without it
 *                      an IS agent, which reaches the pod ONLY through Hub
 *                      Protocol, could never declare that one unit of work
 *                      blocks another — a first-class primitive it is expected
 *                      to use.
 *   - `spawned_from` — producer + reader in `@synap/database`'s
 *                      `session-spawn.ts` (work lineage).
 *   - `activates`    — producer in `playbooks.ts` / `services/rules`, reader in
 *                      `services/rules` (automation → playbook).
 *
 * `provides_credential` is deliberately NOT here. Migration 0161 RETIRED it —
 * it folded every such edge onto its target secret and then `DELETE FROM links
 * WHERE link_type = 'provides_credential'`; dynamic tool auth now lives on the
 * secrets connection registry (see `routers/tools.ts`, which says so in as many
 * words). It has ZERO producers and ZERO readers in TypeScript. Allowlisting it
 * for symmetry would let an agent create edges nothing can interpret — the very
 * defect the `governance_rule` removal recorded one level up, in the endpoint
 * union. It stays out until a producer lands.
 */
const LINK_TYPES = [
  "grants",
  "requires",
  "instantiated_from",
  "used",
  "targets",
  "produced",
  "member_of",
  "feeds",
  "promoted_to",
  "provided_by",
  "about",
  "documents",
  "concerns",
  "activates",
  "spawned_from",
  "blocked_by",
  // A --replaces--> B: "this step replaces that one". Producer + reader:
  // `services/links/dependency-links.ts` (+ the node neighbourhood, and
  // `deriveOpenBlockers`, which re-points B's dependents at A).
  "replaces",
  "uses",
  // participant(agent) --dispatched_via--> tool: an external agent's BINDING.
  // Listed because it has a producer (the type-SSOT tripwire demands it), and
  // REFUSED below: only a person binds an agent, through
  // `agentUsers.setBinding`. An agent writing it could re-point its own
  // dispatch at a tool of its choosing.
  "dispatched_via",
  // participant(agent) --assigned_to--> playbook|profile|project|workspace.
  // REFUSED below like dispatched_via: only a person assigns an agent, through
  // `agentUsers.setAssignment` — an agent writing it could staff itself.
  "assigned_to",
  // session|track --serves--> track: work done FOR a goal. Producer: THE
  // dependency door (below, `governedDependencyLink`); reader: the goal
  // rollup (`services/status/status-rollup.ts`).
  "serves",
  // track --advances--> workspace: the goal moves a pillar (a space its
  // project uses). Producer: THE dependency door (project-uses floor, one
  // primary per goal); reader: the pillar health read
  // (`services/projects/pillar-health.ts`).
  "advances",
  // session --orchestrated_by--> session. Listed because it has a producer,
  // REFUSED below: only the orchestrator door writes it, governed, with the
  // hold and the room notes that make it mean something.
  "orchestrated_by",
  // capability(add-on) --extends--> capability(base). Listed because it has a
  // producer, REFUSED below: only the capability applier writes it, after it
  // found the base installed (services/capabilities/addon.ts).
  "extends",
  // <anchor> --attaches--> view|document|cell_instance. Listed because it has
  // a producer, REFUSED below: the surfaces door writes it
  // (services/surfaces/attach.ts), with both ends floored and governed as
  // `surface/attach`.
  "attaches",
] as const;

/** Link types this door names but never writes — each has its own human door. */
const HUMAN_DOOR_LINK_TYPES: Readonly<Record<string, string>> = {
  dispatched_via:
    "dispatched_via links bind an agent to the tool the pod dispatches it through; a person sets them with agentUsers.setBinding, never through this door",
  assigned_to:
    "assigned_to links say which agent takes a playbook's, kind's, project's or space's work; a person sets them with agentUsers.setAssignment, never through this door",
  orchestrated_by:
    "orchestrated_by links are written when an orchestrator starts over a set of sessions (POST /focus-sessions/orchestrate), never through this door",
  extends:
    "extends links are written when an add-on is installed on its base tool (market.install or capabilities.install), never through this door",
  attaches:
    "attaches links put a surface on an object; write them with POST /surfaces/attach (or POST /surfaces to make one), never through this door",
};

/**
 * Refusals from the `blocked_by` floor. `not_found` is 404 for BOTH a missing
 * session and one owned by someone else: the floor cannot tell them apart, and
 * a 403 for "exists but not yours" would turn this door into an existence
 * oracle for other users' session ids.
 */
const BLOCKER_REFUSALS = {
  self_blocker: { status: 400, error: "A session cannot be blocked by itself" },
  not_found: { status: 404, error: "Session not found" },
  cycle: { status: 400, error: DEPENDENCY_CYCLE_ERROR },
  release_differs: { status: 409, error: RELEASE_DIFFERS_ERROR },
} as const;

const CreateLinkRequestSchema = z.object({
  userId: z.string().optional(),
  workspaceId: z.string().uuid().optional(),
  fromType: z.enum(LINK_ENDPOINT_TYPES),
  fromId: z.string().min(1),
  toType: z.enum(LINK_ENDPOINT_TYPES),
  toId: z.string().min(1),
  linkType: z.enum(LINK_TYPES),
  metadata: z.record(z.string(), z.any()).optional(),
  agentUserId: z.string().uuid().optional(),
  reasoning: z.string().optional(),
});

/**
 * What this door never writes, by the edge alone: a type or an end that has a
 * door of its own. Asked again of an approved link (`handed-over.ts`).
 */
export function linkDoorRefusal(edge: {
  fromType: string;
  toType: string;
  linkType: string;
  metadata?: unknown;
}): { error: string; status: 400 | 403 } | null {
  const either = (types: ReadonlySet<string>) =>
    types.has(edge.fromType) || types.has(edge.toType);
  if (either(SYSTEM_WRITTEN_ENDPOINT_TYPES)) {
    return {
      status: 400,
      error:
        "document links are written by the pod when a capture is structured; they cannot be created here",
    };
  }
  const humanDoor = HUMAN_DOOR_LINK_TYPES[edge.linkType];
  if (humanDoor) return { status: 403, error: humanDoor };
  if (either(SURFACE_ENDPOINT_TYPES)) {
    return {
      status: 400,
      error:
        "a view or a cell is linked to an object as an attached surface: use POST /surfaces/attach",
    };
  }
  // `spawned_from` metadata is written ONLY by its producer
  // (`recordSessionSpawn`), after the start door's checks: `forOutput` (W7)
  // names the parent output a lane fills when it closes done, and `suspended`
  // makes it a detour.
  if (edge.linkType === "spawned_from" && edge.metadata !== undefined) {
    return {
      status: 400,
      error:
        "spawned_from links do not support metadata: start the child with parentSessionId (and forOutput) instead",
    };
  }
  if (
    edge.linkType === "uses" &&
    (edge.fromType !== "project" || edge.toType !== "workspace")
  ) {
    return {
      status: 400,
      error: "uses links must be project --uses--> workspace (the INDEX door)",
    };
  }
  return null;
}

/** The edge an approved link asks for, or null when this door never files it. */
export function readLinkOfThisDoor(data: unknown) {
  const { data: edge } = CreateLinkRequestSchema.safeParse(data);
  return edge && !linkDoorRefusal(edge) ? edge : null;
}

export function registerLinksRoutes(app: HubHono): void {
  registerOpenApi(app, {
    method: "post",
    path: "/links",
    tags: ["Links"],
    summary: "Create a config/runtime link edge",
    description:
      "Creates a typed edge in the config graph (`links`) — the mirror of `relations`. Can bridge entity DATA to config objects, e.g. entity(knowledge) --about--> tool. Gated by checkPermissionOrPropose.",
    request: {
      body: CreateLinkRequestSchema,
    },
    responses: {
      200: {
        description:
          "Created link, or a proposal when governance defers. For `blocked_by`, `link` is always null (there is no row to hand back through the dedicated producer) and `blockedBy.inserted` distinguishes a new edge (1) from an already-existing one (0).",
        schema: z.object({ status: z.string() }).passthrough(),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Session not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  /**
   * POST /links
   */
  app.post("/links", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const body = (await c.req.json().catch(() => null)) as {
      userId?: string;
      workspaceId?: string;
      fromType?: string;
      fromId?: string;
      toType?: string;
      toId?: string;
      linkType?: string;
      metadata?: Record<string, unknown>;
      agentUserId?: string;
      reasoning?: string;
      /** The session the caller works in; the gate files the write under it. */
      sessionId?: string;
    } | null;
    if (!body) return c.json({ error: "Invalid JSON in request body" }, 400);

    const parsed = CreateLinkRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: `Invalid link payload: ${parsed.error.message}` },
        400
      );
    }
    const notHere = linkDoorRefusal(parsed.data);
    if (notHere) return c.json({ error: notHere.error }, notHere.status);

    // Bind acting identity + workspace to the authenticated principal, and
    // membership-check the workspace (closes the IDOR — same as POST /relations).
    const acting = await resolveActingContext(c, body);
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    const { userId, workspaceId } = acting;

    // `blocked_by` has a dedicated producer (`addSessionBlocker`) whose floor —
    // session endpoints, no self-edge, BOTH sessions owned by the caller — is
    // what makes its owner-blind readers safe. A raw edge from this door would
    // let an agent point its session at a stranger's and have the unblock
    // reactor notify it with the stranger's session title. Validate BEFORE
    // governance, or an invalid edge becomes a proposal that approval writes.
    // `blocked_by` between two SESSIONS keeps its dedicated, owner-floored
    // session door below (its response shape is a contract). Every OTHER
    // dependency edge — `blocked_by` across kinds (entity · session · track)
    // and `replaces` — and the `serves` work edge (session | goal → goal,
    // `metadata.criterionKey` checked there) go through THE generic door
    // (`governedDependencyLink`): endpoint floor, governance in the BLOCKED
    // end's workspace, the one store write, `link.create.completed`.
    const isSessionPair =
      parsed.data.fromType === "session" && parsed.data.toType === "session";
    const isGenericDependency =
      isWorkLinkType(parsed.data.linkType) &&
      !(parsed.data.linkType === "blocked_by" && isSessionPair);
    const isBlockedBy = parsed.data.linkType === "blocked_by" && isSessionPair;
    // The BLOCKED session's own workspace — what the edge will be stamped
    // with (via `addSessionBlocker`) and the workspace governance must judge
    // in, so a filed proposal's `workspaceId` always matches the edge it
    // would create. Populated below only for `blocked_by`.
    let blockedByWorkspaceId: string | null = null;
    // The one metadata a session → session `blocked_by` takes: `releaseOn`,
    // the PR whose merge releases it (the same parser as the MCP door's
    // `<id>:pr:<owner/name>#<n>`). Anything else is refused, never dropped.
    let releaseOn: string | null = null;
    if (isBlockedBy && parsed.data.metadata !== undefined) {
      const meta = parsed.data.metadata;
      const keys = Object.keys(meta);
      if (keys.some((k) => k !== RELEASE_ON_KEY)) {
        return c.json(
          {
            error: `blocked_by links between sessions take no metadata but ${RELEASE_ON_KEY}`,
          },
          400
        );
      }
      if (keys.length > 0) {
        releaseOn = parseReleaseOn(meta[RELEASE_ON_KEY]);
        if (!releaseOn) return c.json({ error: RELEASE_ON_PROBLEM }, 400);
      }
    }
    // EVERY endpoint must be an object the caller can see, BEFORE governance —
    // otherwise an invisible id becomes a proposal (a name oracle on read-back,
    // and an edge approval would write). One canonical read floor per type;
    // an invisible and a nonexistent id get the identical refusal. This also
    // covers what used to be inline here: a workspace endpoint's membership
    // (a member of A must not wire an edge naming B) and the `uses` project.
    const endpointRefusal = await checkLinkEndpointsVisible(
      parsed.data,
      userId,
      workspaceId ?? null
    );
    if (endpointRefusal) {
      return c.json({ error: endpointRefusal.error }, endpointRefusal.status);
    }

    if (isBlockedBy) {
      const valid = await validateSessionBlocker({
        sessionId: parsed.data.fromId,
        blockerSessionId: parsed.data.toId,
        userId,
        ...(releaseOn ? { releaseOn } : {}),
      });
      if (!valid.ok) {
        const refusal = BLOCKER_REFUSALS[valid.reason];
        return c.json({ error: refusal.error }, refusal.status);
      }
      blockedByWorkspaceId = valid.workspaceId;
    }

    try {
      // Falls back to the key's own bound agent identity when the body omits
      // `agentUserId` — mirrors `runs.ts`. Without it, a `hub_inbound` key
      // that leaves `agentUserId` out of the body is governed as the human
      // instead of the agent it authenticated as.
      const agentUserId =
        body.agentUserId || (c.get("agentUserId") as string | undefined);
      const actorResolution = await resolveActorId(agentUserId, userId);
      if ("error" in actorResolution)
        return c.json({ error: actorResolution.error }, 400);
      const actorId = actorResolution.actorId;
      // The session this write belongs to, checked ONCE for every gate below:
      // the verified header, or a body handle that is the caller's own. A body
      // handle that is not is refused (a session that asks first must hold the
      // write that names it).
      const sessionId =
        (await requireOwnedSessionHandle(
          userId,
          c.get("sessionId"),
          typeof body.sessionId === "string" ? body.sessionId : undefined
        )) ?? null;

      if (isGenericDependency) {
        const result = await governedDependencyLink({
          edge: {
            fromType: parsed.data.fromType,
            fromId: parsed.data.fromId,
            toType: parsed.data.toType,
            toId: parsed.data.toId,
            linkType: parsed.data.linkType as WorkLinkType,
          },
          userId,
          agentUserId: actorId !== userId ? actorId : undefined,
          requestWorkspaceId: workspaceId ?? null,
          sessionId,
          ...(typeof body.reasoning === "string"
            ? { reasoning: body.reasoning }
            : {}),
          ...(parsed.data.metadata ? { metadata: parsed.data.metadata } : {}),
          door: "POST /links",
        });
        switch (result.status) {
          case "refused":
            return c.json({ error: result.error }, result.httpStatus);
          case "denied":
            return c.json({ error: result.reason }, 403);
          case "proposed":
            return jsonGoverned(c, {
              status: "proposed",
              proposalId: result.proposalId,
              reviewPath: result.reviewPath,
              reviewUrl: result.reviewUrl,
            });
          case "created":
          case "exists":
            // Honest: an edge that was already there is `exists`, not
            // `created` (additive — this branch is new for these pairs).
            return c.json({
              status: result.status,
              link: null,
              dependency: {
                linkId: result.linkId,
                inserted: result.inserted,
              },
            });
          default:
            return c.json({ error: "Unexpected dependency result" }, 500);
        }
      }

      // `project --uses--> workspace` goes through THE governed `uses` writer
      // (`setProjectWorkspaceMembershipGoverned`), shared with tRPC and MCP:
      // the gate at pod scope, `metadata.purpose` (the pillar's line) carried
      // and replayed — never dropped by a raw edge write.
      if (parsed.data.linkType === "uses") {
        // `metadata.purpose`: a string sets it, `null` clears it, absent
        // leaves it. Any other value is refused, never read as a clear.
        const meta = parsed.data.metadata;
        const rawPurpose = meta && "purpose" in meta ? meta.purpose : undefined;
        if (
          rawPurpose !== undefined &&
          rawPurpose !== null &&
          typeof rawPurpose !== "string"
        ) {
          return c.json(
            {
              error:
                "metadata.purpose is text (a string), or null to clear it.",
            },
            400
          );
        }
        const purpose = rawPurpose as string | null | undefined;
        const outcome = await setProjectWorkspaceMembershipGoverned({
          userId,
          agentUserId: actorId !== userId ? actorId : undefined,
          projectId: parsed.data.fromId,
          workspaceId: parsed.data.toId,
          member: true,
          ...(purpose !== undefined ? { purpose } : {}),
          ...(typeof body.reasoning === "string" && body.reasoning.trim()
            ? { reasoning: body.reasoning.trim() }
            : {}),
          sessionId,
          door: "POST /links",
        });
        if (outcome.status === "proposed") {
          return jsonGoverned(c, {
            status: "proposed",
            proposalId: outcome.proposalId,
            reviewPath: outcome.reviewPath,
            reviewUrl: outcome.reviewUrl,
          });
        }
        return c.json({
          status: "created",
          link: null,
          uses: { indexed: true },
        });
      }

      // `userId` must stay the acting human (`proposals.subjectUserId`'s
      // source — see `applyApprovedBlockedBy`); `actorId` goes in `agentUserId`
      // only when it differs, mirroring `runs.ts`. For `blocked_by`, judge in
      // the BLOCKED session's workspace so a filed proposal matches the edge.
      const perm = await checkPermissionOrPropose({
        userId,
        agentUserId: actorId !== userId ? actorId : undefined,
        ...(sessionId ? { sessionId } : {}),
        workspaceId: isBlockedBy ? blockedByWorkspaceId : workspaceId,
        subjectType: "link",
        action: "create",
        ...(typeof body.reasoning === "string" && body.reasoning.trim()
          ? { reasoning: body.reasoning.trim() }
          : {}),
        data: {
          // Human title so the proposal inbox shows a meaningful label
          // ("Session blocked by session") instead of "Untitled". Words from
          // the vocabulary door, never the edge's machine form ("session
          // --blocked_by--> session"), which the receipt session it names
          // read as "session session" (dogfood e3c39721 §4).
          title: linkProposalTitle(parsed.data),
          fromType: parsed.data.fromType,
          fromId: parsed.data.fromId,
          toType: parsed.data.toType,
          toId: parsed.data.toId,
          linkType: parsed.data.linkType,
          ...(releaseOn ? { metadata: { [RELEASE_ON_KEY]: releaseOn } } : {}),
        },
      });
      if ("denied" in perm && perm.denied) {
        return c.json({ error: perm.reason }, 403);
      }
      if ("proposalId" in perm) {
        return jsonGoverned(c, {
          status: "proposed",
          proposalId: perm.proposalId,
          reviewPath: perm.reviewPath,
          reviewUrl: perm.reviewUrl,
        });
      }

      // Undo record for an AUTO-APPROVED edge: the row this call inserted, or
      // the empty record when the edge already existed (created nothing).
      const receiptId =
        "granted" in perm ? perm.autoApprovedProposalId : undefined;
      const stampLink = (linkId: string | undefined) =>
        stampAutoApprovedCreate({
          receiptId,
          record: linkId ? { linkIds: [linkId] } : {},
          door: "POST /links",
        });

      if (isBlockedBy) {
        // `addSessionBlocker` derives the edge's workspace itself from the
        // blocked session's own row — the same source `blockedByWorkspaceId`
        // above was read from, so this is a re-validation at write time
        // (ownership may have shifted), never a second, independent source.
        // `from --blocked_by--> to` ≡ addBlocker(sessionId: from, blocker: to).
        const result = await addSessionBlocker({
          sessionId: parsed.data.fromId,
          blockerSessionId: parsed.data.toId,
          userId,
          ...(releaseOn ? { releaseOn } : {}),
        });
        if (!result.linked) {
          const refusal = BLOCKER_REFUSALS[result.reason];
          return c.json({ error: refusal.error }, refusal.status);
        }
        await stampLink(result.linkId);
        // `link` is always null — there is no row to hand back through the
        // dedicated producer; `blockedBy.inserted` (1 = new edge, 0 = already
        // existed) distinguishes this from the generic door's shape.
        return c.json({
          status: "created" as const,
          link: null,
          blockedBy: { inserted: result.inserted },
        });
      }

      const created = await createLink({
        workspaceId,
        fromType: parsed.data.fromType as LinkEndpointType,
        fromId: parsed.data.fromId,
        toType: parsed.data.toType as LinkEndpointType,
        toId: parsed.data.toId,
        linkType: parsed.data.linkType as LinkType,
        metadata: parsed.data.metadata,
      });
      await stampLink(created?.id);

      return c.json({ status: "created", link: created ?? null });
    } catch (err) {
      logger.error({ err }, "createLink failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  registerOpenApi(app, {
    method: "get",
    path: "/links",
    tags: ["Links"],
    summary: "Read a node's links (neighbours in the config/runtime graph)",
    description:
      "Returns every edge touching (type, id) — the REST mirror of the canonical getLinksFor reader. Lets any agent/app traverse the graph (tool↔vault, skill↔tool, session↔used→tool, playbook→grants→capability) uniformly. Scoped to the caller's visible workspaces.",
    request: {
      query: z.object({
        type: z.enum(LINK_ENDPOINT_TYPES),
        id: z.string().min(1),
      }),
    },
    responses: {
      200: {
        description: "The edges touching this node",
        schema: z.object({ links: z.array(z.record(z.string(), z.any())) }),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  /**
   * GET /links?type=&id= — neighbour read. The canonical getLinksFor reader,
   * exposed over REST so external agents/cells can traverse the graph the same
   * way the tRPC `playbooks.links.getFor` does for the frontend.
   */
  app.get("/links", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const type = c.req.query("type");
    const id = c.req.query("id");
    if (
      !type ||
      !id ||
      !(LINK_ENDPOINT_TYPES as readonly string[]).includes(type)
    ) {
      return c.json(
        {
          error:
            "Query params `type` (a link endpoint type) and `id` are required",
        },
        400
      );
    }
    // Bind acting identity to the authenticated principal (workspace scoping is
    // applied inside getLinksFor via userVisibleWhere).
    const acting = await resolveActingContext(c, {});
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);

    try {
      const links = await getLinksFor(
        acting.userId,
        type as LinkEndpointType,
        id
      );
      return c.json({ links });
    } catch (err) {
      logger.error({ err }, "getLinksFor failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });
}
