/**
 * Hub Protocol REST — proposals
 */

import { sessionOfWrite } from "../_middleware/session.js";
import {
  presenceProofSchema,
  type PresenceProof,
} from "@synap-core/types/presence";
import { z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { getConfinedWorkspace } from "../confine-workspace.js";

import { ErrorSchema, uuidQueryParam } from "./_codecs/_openapi.js";
import {
  CreateProposalRequestSchema,
  CreateProposalResponseSchema,
  ListProposalsQuerySchema,
  PROPOSAL_STATUS_FILTERS,
  PROPOSAL_VIEWS,
  ProposalBasicSchema,
  type ProposalStatusFilter,
  toProposalBasic,
  UpdateProposalRequestSchema,
  WireProposalSchema,
} from "./_codecs/proposal.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  errCode,
  getCaller,
  hasScope,
  httpStatusForTrpcError,
  isUuid,
  logger,
  rejectAgentReviewer,
  resolveProposalId,
  type HubHono,
  readJsonBody,
} from "./_shared.js";
import { refusalBody } from "./_presence.js";
import { createEventBackedProposal } from "../../../utils/event-backed-proposal.js";
import { refusesWithATap } from "../../../services/proposals/ordinary-approval.js";
import { filingRefusalOf } from "../../../services/proposals/can-apply.js";
import { getRequestGrant } from "@synap/database";
import { isFencedGrant } from "../../../access/grant-door-fence.js";
import { fencedProposalVerdict } from "../../../access/fenced-proposal.js";
import { proposalTargetSpace } from "../../../access/proposal-target-space.js";
import {
  createDevApprovalProposal,
  DEV_APPROVAL_SCHEMAS,
  DEV_DEPLOY_APPROVAL_TYPE,
  DEV_PLAN_APPROVAL_TYPE,
  type DevApprovalType,
} from "../../../services/proposals/dev-approval.js";
import { proposalsRouter as mainProposalsRouter } from "../../proposals.js";
import { assertMayDecideProposal } from "../../proposals/review-authority.js";
import { createHubProtocolCallerContext } from "../utils.js";
import {
  PROPOSAL_IDS_FILTER_MAX,
  proposalIdsFilterSchema,
} from "../../proposals/scope-conditions.js";
import {
  PROPOSAL_ITEM_REJECTION_REASONS,
  PROPOSAL_REJECTION_REASONS,
} from "@synap-core/types/proposals";
import {
  identityResolutionByRefInput,
  identityResolutionInput,
} from "../../proposals/executors/identity-resolution.js";
import { isAgentCaller } from "../../../services/library/agent-door.js";
import { ACCESS_DOORS } from "../../../services/proposals/proposal-class.js";

/** Page size when the caller names none — matches the historical tRPC default,
 *  so an existing caller that sends no `limit` sees byte-identical membership. */
export const DEFAULT_PAGE_SIZE = 50;
/** Upper bound on one page. MUST match the `.max()` on the procedure's `limit`
 *  (`hub-protocol/proposals.ts`) — a smaller value here silently caps callers
 *  below the documented maximum, a larger one turns into a zod 500. */
export const MAX_PAGE_SIZE = 200;
/** Deepest reachable offset. `offset` is a native SQL OFFSET on the procedure,
 *  so this is a sanity bound on absurd input, not a cost ceiling. */
export const MAX_OFFSET = 100_000;

/** Request types whose executor is picked by the type: the target each is filed on. */
const REQUEST_TYPE_TARGET: Readonly<Record<string, string>> = {
  "messaging.external.send": "messaging",
  "capability.run": "capability",
  "provider.action": "provider",
};

/**
 * Older names of those targets, read as the one each type is filed on (an
 * intelligence service of an earlier release files an external send on
 * `messaging_conversation`). The row is stored under the current name.
 */
const REQUEST_TYPE_TARGET_ALIASES: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  "messaging.external.send": { messaging_conversation: "messaging" },
};

/** The refusal of an `expectedRevision` that is not one. */
const EXPECTED_REVISION_INVALID =
  "Invalid expectedRevision (non-negative integer)";

/** Is this body field a revision a decision may name, or absent (an older client)? */
function isExpectedRevision(value: unknown): value is number | undefined {
  return (
    value === undefined ||
    (typeof value === "number" && Number.isInteger(value) && value >= 0)
  );
}

/** `expectedRevision` as the reject doors document it. */
const expectedRevisionField = z
  .number()
  .int()
  .min(0)
  .optional()
  .describe(
    "The revision the person saw (`revisionHistory.length`). A proposal revised since is refused with 409, code REVIEWED_REVISION_STALE, and nothing changes. Absent: not compared."
  );

/** POST /proposals/dev-approval request body. */
const DevApprovalRequestSchema = z
  .object({
    type: z
      .enum([DEV_PLAN_APPROVAL_TYPE, DEV_DEPLOY_APPROVAL_TYPE])
      .describe("Which dev-loop gate is being filed."),
    workspaceId: uuidQueryParam.nullable().optional(),
    projectId: z.string().nullable().optional(),
    channelId: z.string().optional(),
    sourceMessageId: z.string().optional(),
    payload: z
      .union([
        DEV_APPROVAL_SCHEMAS[DEV_PLAN_APPROVAL_TYPE],
        DEV_APPROVAL_SCHEMAS[DEV_DEPLOY_APPROVAL_TYPE],
      ])
      .describe("The gate payload — shape is determined by `type`."),
  })
  .openapi("DevApprovalRequest");

/** POST /proposals/dev-approval response. */
const DevApprovalResponseSchema = z
  .object({
    id: z.string(),
    status: z.string(),
    sessionId: z.string(),
    handsOff: z
      .object({
        answered: z.boolean(),
        windowId: z.string().optional(),
        reason: z.string().optional(),
      })
      .optional()
      .describe(
        "Present only while the person's hands-off window runs: whether it answered (never the person's own approval), or why the approval waits."
      ),
  })
  .openapi("DevApprovalResponse");

export function registerProposalsRoutes(app: HubHono): void {
  // ── OpenAPI metadata for /proposals* routes ──────────────────────────────
  registerOpenApi(app, {
    method: "get",
    path: "/proposals",
    tags: ["Proposals"],
    summary: "List proposals",
    description:
      "Returns proposals for the authenticated user / a workspace. Default status filter is `pending`; " +
      "`auto_approved` lists the audit receipts of agent writes that executed immediately under governance. " +
      "`view=basic` returns the summary representation (identity + provenance, no `data`); the default " +
      "`view=full` returns the detailed representation unchanged.",
    request: {
      query: ListProposalsQuerySchema,
    },
    responses: {
      200: {
        // The handler returns the tRPC `listProposals` result verbatim, which
        // is `{ proposals: [...] }` — NOT a bare array. The previous
        // `z.array(WireProposalSchema)` declaration never matched the wire.
        description:
          "Proposals — full rows by default, basic rows when `view=basic`",
        schema: z.object({
          proposals: z.union([
            z.array(WireProposalSchema),
            z.array(ProposalBasicSchema),
          ]),
          limit: z.number().describe("Effective page size after clamping."),
          offset: z.number().describe("Effective offset after clamping."),
          total: z
            .number()
            .describe(
              "How many proposals match, not the size of the page. With " +
                "`decidable=me`, how many the caller may decide."
            ),
          decidable: z
            .object({
              applied: z
                .boolean()
                .describe(
                  "False for an agent's key: the list is then unfiltered."
                ),
              totalIsExact: z
                .boolean()
                .describe(
                  "False when more proposals match than are judged in one " +
                    "read (the newest 1000): `total` is then a floor (at " +
                    "least), and older ones are not in any page."
                ),
            })
            .optional()
            .describe("Present when `decidable=me` was asked."),
          hasMore: z
            .boolean()
            .describe(
              "True when at least one row exists past this page — the signal " +
                "that distinguishes a full page from the end of the queue."
            ),
        }),
      },
      400: {
        description:
          "Malformed sessionId/workspaceId/recipient/proposalIds, or unknown status / view / decidable",
        schema: ErrorSchema,
      },
      403: { description: "Missing scope", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "get",
    path: "/proposals/{id}",
    tags: ["Proposals"],
    summary: "Get a single proposal by id",
    description:
      "Fetches one proposal's full current state — including `data` (e.g. a " +
      "capability.run proposal's `runResult` once approved). Callers previously " +
      "had no single-lookup door and had to page through GET /proposals to find " +
      "one by id.",
    request: {
      params: z.object({ id: z.string() }),
    },
    responses: {
      200: { description: "The proposal", schema: WireProposalSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Proposal not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "patch",
    path: "/proposals/{id}",
    tags: ["Proposals"],
    summary: "Revise a pending proposal",
    description:
      "Replaces a pending proposal's payload (e.g. AI revising its proposal after user feedback). Does NOT re-run the event pipeline.",
    request: {
      params: z.object({ id: z.string() }),
      body: UpdateProposalRequestSchema,
    },
    responses: {
      200: { description: "Updated proposal", schema: WireProposalSchema },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Proposal not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/proposals/{id}/revert",
    tags: ["Proposals"],
    summary: "Revert an approved proposal",
    description:
      "Undoes the effect of an approved/auto-approved proposal. A create: deletes the entities/relations/documents the approval created. An entity update: restores each field and property from the record stamped when it applied, compare-and-set — a key edited since is kept and reported in `skipped`. An entity delete: restores the soft-deleted entity. An update with no apply-time record (applied before undo existed, or a non-entity update), and a delete of anything but an entity (a hard delete), cannot be reverted and return 501.",
    request: {
      params: z.object({ id: z.string() }),
      body: z.object({ reason: z.string().optional() }),
    },
    responses: {
      200: {
        description: "Revert applied",
        schema: z.object({
          success: z.boolean(),
          reverted: z.object({
            entityIds: z.array(z.string()).optional(),
            relationIds: z.array(z.string()).optional(),
            documentIds: z.array(z.string()).optional(),
          }),
        }),
      },
      400: {
        description: "Not revertible (wrong status)",
        schema: ErrorSchema,
      },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Proposal not found", schema: ErrorSchema },
      501: { description: "Revert not supported", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/proposals/{id}/approve",
    tags: ["Proposals"],
    summary: "Approve a pending proposal",
    description:
      "Approves a pending proposal, executing its effect immediately. Delegates to the canonical `proposals.approve` tRPC mutation, then re-fetches the proposal so the response carries its post-execution state (e.g. a capability.run's `data.runResult` — success + returned data, or the exact denial reason on failure) in the SAME round trip instead of requiring a separate GET.",
    request: {
      params: z.object({ id: z.string() }),
      body: z.object({
        identityResolution: z
          .object({
            verb: z.enum([
              "fill_empty",
              "keep_existing",
              "use_capture",
              "separate",
            ]),
            existingEntityId: z.string().uuid().optional(),
          })
          .optional()
          .describe(
            "Weak same-name choice for a single entity/create. fill_empty, keep_existing, and use_capture require existingEntityId. separate does not. Absent ⇒ today's create."
          ),
        identityResolutionByRef: z
          .record(
            z.string(),
            z.object({
              verb: z.enum([
                "fill_empty",
                "keep_existing",
                "use_capture",
                "separate",
              ]),
              existingEntityId: z.string().uuid().optional(),
            })
          )
          .optional()
          .describe(
            "Composite per-create choice, keyed by the entity ref dispositions use. One entry is not applied to any other op."
          ),
        allowToday: z
          .boolean()
          .optional()
          .describe(
            "Held-writes packs only (agent/held_writes): also lift the agent's daily write ceiling to 2x the current limit until the next 00:00 UTC, so its next writes today are not held again. A person's act: refused for an agent credential and without the authority to author that ceiling (pod admin). 400 on any other proposal or a pack already decided. The response then carries allowedToday {ceilingId, agentUserId, limit, previousLimit, expiresAt, alreadyAllowed}. With no daily limit in force (no ceiling row, the default), nothing is raised and allowedToday is absent."
          ),
      }),
    },
    responses: {
      200: {
        description: "Proposal approved",
        schema: z.object({
          success: z.boolean(),
          proposalId: z.string(),
          proposal: WireProposalSchema.optional(),
          primaryId: z
            .string()
            .optional()
            .describe(
              "The row the approval produced or LINKED to, when the executor reports one — e.g. the focus session a `focus_session/create` approval inserted, or the existing open session it reused."
            ),
          linked: z
            .number()
            .optional()
            .describe(
              "How many existing rows the approval linked to instead of creating (e.g. 1 when an open session of the same goal and scope already existed)."
            ),
          identity: z
            .object({
              verb: z.enum([
                "fill_empty",
                "keep_existing",
                "use_capture",
                "separate",
              ]),
              entityId: z.string(),
              filled: z.array(z.string()).optional(),
              conflicts: z
                .array(
                  z.object({
                    key: z.string(),
                    kept: z.any(),
                    incoming: z.any(),
                  })
                )
                .optional(),
            })
            .optional()
            .describe(
              "Set when an identity resolution ran. Not stored on the proposal row — only this response carries it. fill_empty includes filled and conflicts."
            ),
          identities: z
            .array(
              z.object({
                ref: z.string(),
                verb: z.enum([
                  "fill_empty",
                  "keep_existing",
                  "use_capture",
                  "separate",
                ]),
                entityId: z.string(),
                filled: z.array(z.string()).optional(),
                conflicts: z
                  .array(
                    z.object({
                      key: z.string(),
                      kept: z.any(),
                      incoming: z.any(),
                    })
                  )
                  .optional(),
              })
            )
            .optional()
            .describe(
              "Composite: one entry per op that ran a resolution. Singular identity is also set when exactly one op resolved."
            ),
          allowedToday: z
            .object({
              ceilingId: z.string(),
              agentUserId: z.string(),
              limit: z.number().int(),
              previousLimit: z.number().int(),
              expiresAt: z.string(),
              alreadyAllowed: z.boolean(),
            })
            .optional()
            .describe(
              "Set when allowToday was passed: the agent's daily write ceiling for the rest of the UTC day (limit), the one it was raised from (previousLimit, back in force at expiresAt), and whether an earlier allow-today had already raised it."
            ),
        }),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Proposal not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/proposals/{id}/approve-in-app",
    tags: ["Proposals"],
    summary: "Approve an ordinary request with a tap inside a trusted app",
    description:
      "For a pod app the person signed in to (acting as the person) that a pod admin marked trusted, and whose connection holds `proposal.approve_ordinary` in the proposal's space: approves a request that only creates or updates ordinary records or documents, can be undone and needs no proof. Also a request to start a playbook, when Synap AI runs it alone and it cannot send, delete, share or act outside the pod; it starts that one run and never renews a rule's right to start the playbook on its own. `expectedRevision` (the `revisionHistory.length` the app showed) is REQUIRED and refused when stale (409). Anything else answers 403 with `code: OPEN_THE_SHEET`: open the pod's confirm sheet instead. `GET /proposals/{id}` tells in advance (`decidableHere`).",
    request: {
      params: z.object({ id: z.string() }),
      body: z.object({
        expectedRevision: z
          .number()
          .int()
          .min(0)
          .describe(
            "The revision the person saw (`revisionHistory.length`). Required: a request revised since is refused with 409 and nothing changes."
          ),
        comment: z.string().max(2000).optional(),
      }),
    },
    responses: {
      200: {
        description: "Proposal approved",
        schema: z.object({
          success: z.boolean(),
          proposalId: z.string(),
          proposal: WireProposalSchema.optional(),
        }),
      },
      400: { description: "Invalid body", schema: ErrorSchema },
      403: {
        description: "`code: OPEN_THE_SHEET` — approve on the pod's sheet",
        schema: ErrorSchema,
      },
      409: { description: "Stale revision", schema: ErrorSchema },
      429: { description: "Too many approvals", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/proposals/{id}/reject",
    tags: ["Proposals"],
    summary: "Reject a pending proposal",
    description:
      "Rejects a pending proposal. Delegates to the canonical `proposals.reject` tRPC mutation. A trusted pod app's person connection that holds `proposal.approve_ordinary` (and not `proposal.reject`) may refuse a pending request in that space with the revision it showed: `expectedRevision` is then REQUIRED (400 without it), and a request it may not refuse answers 403 with `code: OPEN_THE_SHEET`.",
    request: {
      params: z.object({ id: z.string() }),
      body: z.object({
        reason: z.string().optional(),
        reasonCode: z.enum(PROPOSAL_REJECTION_REASONS).optional(),
        expectedRevision: expectedRevisionField,
      }),
    },
    responses: {
      200: {
        description: "Proposal rejected",
        schema: z.object({ success: z.boolean(), proposalId: z.string() }),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Proposal not found", schema: ErrorSchema },
      409: {
        description:
          "Already decided, or revised since `expectedRevision` (code REVIEWED_REVISION_STALE)",
        schema: ErrorSchema,
      },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  const itemDoorRequest = {
    params: z.object({
      id: z.string(),
      itemRef: z
        .string()
        .describe(
          "The item's ref in the proposal: `$opN` / an op `ref` for an entity, `$relN` for a relation, or an item pack's `items[].ref`."
        ),
    }),
  };
  const itemDoorResponses = {
    200: {
      description: "Item decision recorded",
      schema: z.object({
        success: z.boolean(),
        proposalId: z.string(),
        itemRef: z.string(),
      }),
    },
    400: { description: "Bad request", schema: ErrorSchema },
    403: { description: "Forbidden", schema: ErrorSchema },
    404: { description: "Proposal not found", schema: ErrorSchema },
    409: {
      description:
        "The proposal is no longer pending, names no such item, or (reject) was revised since `expectedRevision` (code REVIEWED_REVISION_STALE)",
      schema: ErrorSchema,
    },
    500: { description: "Internal error", schema: ErrorSchema },
  };

  registerOpenApi(app, {
    method: "post",
    path: "/proposals/{id}/items/{itemRef}/reject",
    tags: ["Proposals"],
    summary: "Drop one item of a pending proposal",
    description:
      "Drops ONE item of a pending proposal (a candidate of a prospect list, one entity of a capture), at once and durably: the rest of the proposal stays pending, and approving it later leaves this item out. Delegates to the canonical `proposals.rejectItem` tRPC mutation (same review authority and key fences as rejecting the whole proposal).",
    request: {
      ...itemDoorRequest,
      body: z.object({
        reason: z.string().optional(),
        reasonCode: z
          .enum(PROPOSAL_ITEM_REJECTION_REASONS)
          .optional()
          .describe(
            "Why it was dropped. `accepted` = keep it as it is: an item pack never proposes it again."
          ),
        expectedRevision: expectedRevisionField,
      }),
    },
    responses: itemDoorResponses,
  });

  registerOpenApi(app, {
    method: "post",
    path: "/proposals/{id}/items/{itemRef}/restore",
    tags: ["Proposals"],
    summary: "Restore one dropped item of a pending proposal",
    description:
      "Undoes a drop: the item is part of the pending proposal again. Delegates to the canonical `proposals.restoreItem` tRPC mutation.",
    request: itemDoorRequest,
    responses: itemDoorResponses,
  });

  registerOpenApi(app, {
    method: "post",
    path: "/proposals/{id}/items/{itemRef}/revert",
    tags: ["Proposals"],
    summary: "Undo one applied item of an approved cleanup pack",
    description:
      "Undoes ONE item of an approved cleanup pack through its action's own undo, from what applying it recorded: the rest of the pack stays applied, and the item reads `reverted` (it is not proposed again for a while). Refused when the item was not applied, its action cannot be undone, or it was already undone. Human review only: an agent credential is refused. Delegates to the canonical `proposals.revertItem` tRPC mutation.",
    request: itemDoorRequest,
    responses: {
      200: {
        description: "Item undone",
        schema: z.object({
          success: z.boolean(),
          proposalId: z.string(),
          ref: z.string(),
          outcome: z.literal("reverted"),
          revertedAt: z.string(),
        }),
      },
      400: {
        description:
          "Not a cleanup pack item, not applied, or its action cannot be undone",
        schema: ErrorSchema,
      },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Proposal or item not found", schema: ErrorSchema },
      409: { description: "Already undone", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/proposals",
    tags: ["Proposals"],
    summary: "Create a proposal",
    description:
      "Creates a pending proposal on behalf of an agent. Returns the new proposal id with status `pending`. It is filed in the space its target is kept in, returned as `workspaceId`; the `workspaceId` sent places only a target that does not exist yet.",
    request: {
      body: CreateProposalRequestSchema,
    },
    responses: {
      200: {
        description: "Created proposal",
        schema: CreateProposalResponseSchema,
      },
      400: { description: "Missing required fields", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: {
        description: "The target does not exist, or the caller may not read it",
        schema: ErrorSchema,
      },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  /**
   * GET /proposals?userId=...&workspaceId=...&status=...
   */
  app.get("/proposals", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Insufficient scope" }, 403);
    }
    const userId = c.req.query("userId") || (c.get("userId") as string);
    const workspaceId = c.req.query("workspaceId");
    const sessionId = c.req.query("sessionId");
    const recipient = c.req.query("recipient");
    // Shape-check the uuid FILTERS before forwarding. Both reach `uuid` columns;
    // a malformed value makes Postgres throw invalid-uuid-syntax, which the
    // catch below maps to 500 — so a client typo reported as a server fault.
    // (Same trap `resolveProposalId` exists to close for proposal ids.) A
    // well-formed id that matches nothing is NOT an error: it correctly returns
    // an empty queue.
    for (const [name, value] of [
      ["sessionId", sessionId],
      ["workspaceId", workspaceId],
      ["recipient", recipient],
    ] as const) {
      if (value && !isUuid(value)) {
        return c.json(
          { error: `Invalid ${name}: "${value}" is not a uuid` },
          400
        );
      }
    }
    // Mirrors the tRPC `listProposals` enum EXACTLY — including `auto_approved`
    // (the audit receipt every auto-approved agent write leaves) and the other
    // terminal states the `proposals.status` column can hold. Validated here
    // rather than blind-cast: an unknown value used to slip past the cast, get
    // rejected by the zod enum downstream, and surface through the catch below
    // as a 500 for what is a client typo.
    const rawStatus = c.req.query("status") || "pending";
    const status = rawStatus as ProposalStatusFilter;
    if (!(PROPOSAL_STATUS_FILTERS as readonly string[]).includes(rawStatus)) {
      return c.json(
        {
          error: `Invalid status: "${rawStatus}". Expected one of ${PROPOSAL_STATUS_FILTERS.join(", ")}`,
        },
        400
      );
    }
    // AIP-157 `view`: absent ⇒ `full` ⇒ byte-for-byte today's response. Only an
    // explicit `view=basic` opts into the summary representation, so no existing
    // caller (or generated client) changes behaviour.
    const rawView = c.req.query("view") ?? "full";
    if (!(PROPOSAL_VIEWS as readonly string[]).includes(rawView)) {
      return c.json(
        {
          error: `Invalid view: "${rawView}". Expected one of ${PROPOSAL_VIEWS.join(", ")}`,
        },
        400
      );
    }
    // Checked like `view`: an unknown value is a 400, never an unfiltered list.
    const rawDecidable = c.req.query("decidable");
    if (rawDecidable !== undefined && rawDecidable !== "me") {
      return c.json(
        { error: `Invalid decidable: "${rawDecidable}". Expected "me"` },
        400
      );
    }
    // ── Pagination ───────────────────────────────────────────────────────────
    // `limit` and `offset` used to be accepted by the router and then DROPPED
    // on the floor: the call below never forwarded them, so the tRPC default of
    // 50 applied to every request and proposals 51+ were unreachable through the
    // Hub API and the CLI. A user working the queue cleared 50 and believed the
    // queue was empty.
    //
    // Both are parsed here and clamped to the SAME ceiling the procedure
    // enforces, so the two can never disagree. The edge clamp exists to turn an
    // over-large request into a capped page rather than a zod 500 — it is not a
    // second, stricter bound. Narrowing it here would silently cap a caller
    // below the documented maximum.
    const parsePositiveInt = (raw: string | undefined): number | null => {
      if (raw === undefined || raw === "") return null;
      if (!/^\d+$/.test(raw)) return NaN;
      return Number(raw);
    };
    const rawLimit = parsePositiveInt(c.req.query("limit"));
    const rawOffset = parsePositiveInt(c.req.query("offset"));
    for (const [name, value] of [
      ["limit", rawLimit],
      ["offset", rawOffset],
    ] as const) {
      if (value !== null && Number.isNaN(value)) {
        return c.json(
          { error: `Invalid ${name}: expected a non-negative integer` },
          400
        );
      }
    }
    // `proposalIds` — comma-separated and/or repeated. Parsed by the SAME
    // schema the procedure applies (uuids, ≤ PROPOSAL_IDS_FILTER_MAX), here so
    // a malformed id is a 400 rather than a zod 500. A present-but-empty value
    // (`?proposalIds=`) is an empty batch: it matches nothing, never "all".
    const rawProposalIds = c.req.queries("proposalIds");
    let proposalIds: string[] | undefined;
    if (rawProposalIds) {
      const parsed = proposalIdsFilterSchema.safeParse(
        rawProposalIds.flatMap((v) =>
          v
            .split(",")
            .map((id) => id.trim())
            .filter(Boolean)
        )
      );
      if (!parsed.success) {
        return c.json(
          {
            error: `Invalid proposalIds: expected at most ${PROPOSAL_IDS_FILTER_MAX} uuids`,
          },
          400
        );
      }
      proposalIds = parsed.data;
    }
    const limit = Math.min(
      Math.max(rawLimit ?? DEFAULT_PAGE_SIZE, 1),
      MAX_PAGE_SIZE
    );
    const offset = Math.min(rawOffset ?? 0, MAX_OFFSET);
    try {
      // No workspaceId = the USER-WIDE queue (the user floor), NOT an arbitrary
      // first workspace. listProposals always applies userVisibleWhere; a
      // workspaceId only NARROWS. The old `|| wsIds[0]` fallback silently scoped
      // the queue to one workspace, hiding proposals everywhere else (e.g. a
      // session proposal filed in a non-default workspace went invisible).
      const caller = await getCaller(c, {
        workspaceId: workspaceId ?? undefined,
      });
      // `limit`/`offset` go to the procedure NATIVELY (SQL LIMIT/OFFSET) and the
      // procedure returns a real `total` — a COUNT under the same predicate it
      // filtered on, so the visibility rule is never forked into a second place.
      //
      // An earlier pass here over-fetched `offset + limit + 1` rows and sliced
      // in-process, because the procedure had no offset input. It has one now.
      // Keeping the over-fetch would mean paying for up to MAX_OFFSET extra rows
      // per request AND discarding the `total` the procedure already computed —
      // which is exactly the number the UI is missing: three surfaces render a
      // page size as if it were the count of what needs you.
      const result = await caller.proposals.listProposals({
        userId,
        ...(workspaceId ? { workspaceId } : {}),
        status,
        ...(sessionId ? { sessionId } : {}),
        ...(proposalIds ? { proposalIds } : {}),
        ...(recipient ? { recipient } : {}),
        // An agent's key keeps the list it had: no verdict, no filter.
        forPerson: !isAgentCaller({
          agentUserId: c.get("agentUserId"),
          keyType: c.get("keyType"),
        }),
        ...(rawDecidable ? { decidable: rawDecidable } : {}),
        limit,
        offset,
      });
      const page = result.proposals as unknown as Record<string, unknown>[];
      const total = result.total;
      const hasMore = result.hasMore;
      const decidable = result.decidable ? { decidable: result.decidable } : {};
      // `limit`/`offset`/`hasMore` are ADDITIVE siblings of `proposals`; every
      // existing consumer reads `.proposals` and is unaffected.
      if (rawView === "basic") {
        return c.json({
          proposals: page.map(toProposalBasic),
          limit,
          offset,
          total,
          hasMore,
          ...decidable,
        });
      }
      return c.json({
        proposals: page,
        limit,
        offset,
        total,
        hasMore,
        ...decidable,
      });
    } catch (err) {
      logger.error({ err }, "listProposals failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  /**
   * GET /proposals/:id
   * Fetch one proposal by id — the single-lookup door that was missing
   * (callers had to page through GET /proposals and filter client-side).
   */
  app.get("/proposals/:id", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Insufficient scope" }, 403);
    }
    const proposalId = c.req.param("id");
    try {
      const userId = c.get("userId") as string;
      const scopes = c.get("scopes") as string[];
      const resolvedId = await resolveProposalId(userId, proposalId);
      const ctx = await createHubProtocolCallerContext(userId, scopes);
      const caller = mainProposalsRouter.createCaller(
        ctx as Parameters<typeof mainProposalsRouter.createCaller>[0]
      );
      const result = await caller.get({ proposalId: resolvedId });
      return c.json(result);
    } catch (err) {
      logger.error({ err, proposalId }, "getProposal failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * PATCH /proposals/:id
   * AI revises a pending proposal (no event pipeline re-run)
   * Body: { data: {...}, summary?: string }
   */
  app.patch("/proposals/:id", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    const proposalId = c.req.param("id");
    const body = (await c.req.json()) as {
      data: Record<string, unknown>;
      summary?: string;
      /** The revision the reviser saw — stale ⇒ CONFLICT (409). */
      expectedRevision?: number;
    };
    try {
      const resolvedId = await resolveProposalId(
        c.get("userId") as string,
        proposalId
      );
      const caller = await getCaller(c);
      const result = await caller.proposals.updateProposal({
        proposalId: resolvedId,
        data: body.data,
        summary: body.summary,
        expectedRevision: body.expectedRevision,
      });
      return c.json(result);
    } catch (err) {
      logger.error({ err, proposalId }, "updateProposal failed");
      // The shared revise core throws CONFLICT for a no-longer-pending proposal
      // (concurrent approve/reject) — surface it as 409, not a blanket 500, so
      // the caller can tell a race from a server fault. Duck-typed (not
      // `instanceof TRPCError` — see httpStatusForTrpcError doc comment: that
      // check is dead in the bundled build).
      const code =
        errCode(err) === "CONFLICT" ? 409 : httpStatusForTrpcError(err);
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        code
      );
    }
  });

  /**
   * POST /proposals/:id/revert
   * Undo an approved/auto-approved proposal's effect. Delegates to the canonical
   * `proposals.revert` tRPC mutation (governed deletes via the entity / relation
   * / document routers) so behavior is identical to the in-app revert.
   */
  app.post("/proposals/:id/revert", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    // SECURITY — revert is a human review action (it executes ungated writes:
    // deletes what a create made, or restores what a delete removed). Block agent
    // credentials — same self-review class the /approve guard closes.
    const blocked = rejectAgentReviewer(c, "revert");
    if (blocked) return blocked;
    const proposalId = c.req.param("id");
    const jsonRead = await readJsonBody(c);
    if (!jsonRead.ok) return jsonRead.res;
    const revertBody = (jsonRead.body ?? {}) as { reason?: unknown };
    const reason =
      typeof revertBody.reason === "string" ? revertBody.reason : undefined;
    try {
      const userId = c.get("userId") as string;
      const scopes = c.get("scopes") as string[];
      const resolvedId = await resolveProposalId(userId, proposalId);
      const ctx = await createHubProtocolCallerContext(userId, scopes);
      const caller = mainProposalsRouter.createCaller(
        ctx as Parameters<typeof mainProposalsRouter.createCaller>[0]
      );
      const result = await caller.revert({ proposalId: resolvedId, reason });
      return c.json(result, 200);
    } catch (err) {
      logger.error({ err, proposalId }, "revertProposal failed");
      const code =
        errCode(err) === "NOT_IMPLEMENTED" ? 501 : httpStatusForTrpcError(err);
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        code
      );
    }
  });

  /**
   * POST /proposals/:id/approve
   * Approve a pending proposal. Delegates to the canonical `proposals.approve`
   * tRPC mutation so behavior is identical to the in-app approve flow.
   */
  app.post("/proposals/:id/approve", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    // SECURITY — an AGENT credential must never APPROVE a proposal (the human
    // review step). See rejectAgentReviewer for the full rationale. Runs
    // BEFORE the body is parsed so an agent key never reaches approve.
    const blocked = rejectAgentReviewer(c, "approve");
    if (blocked) return blocked;
    const proposalId = c.req.param("id");
    const jsonRead = await readJsonBody(c);
    if (!jsonRead.ok) return jsonRead.res;
    const rawBody = (jsonRead.body ?? {}) as {
      identityResolution?: unknown;
      identityResolutionByRef?: unknown;
      allowToday?: unknown;
      expectedRevision?: unknown;
      presence?: unknown;
    };
    // Proof of presence (W3): a sensitive approval carries one, whatever the
    // door; a key's session alone never satisfies it.
    let presence: PresenceProof | undefined;
    if (rawBody.presence !== undefined) {
      const parsed = presenceProofSchema.safeParse(rawBody.presence);
      if (!parsed.success) {
        return c.json(
          { error: "Invalid presence proof", code: "PRESENCE_INVALID" },
          400
        );
      }
      presence = parsed.data;
    }
    // The revision the approver read (`revisionHistory.length`). Required by
    // the approve door for a proposal someone else revised (audit F1).
    if (!isExpectedRevision(rawBody.expectedRevision)) {
      return c.json({ error: EXPECTED_REVISION_INVALID }, 400);
    }
    const expectedRevision = rawBody.expectedRevision;
    if (
      rawBody.allowToday !== undefined &&
      typeof rawBody.allowToday !== "boolean"
    ) {
      return c.json({ error: "Invalid allowToday (boolean)" }, 400);
    }
    const allowToday = rawBody.allowToday === true;
    let identityResolution:
      ReturnType<typeof identityResolutionInput.parse> | undefined;
    if (rawBody.identityResolution !== undefined) {
      const parsed = identityResolutionInput.safeParse(
        rawBody.identityResolution
      );
      if (!parsed.success) {
        return c.json({ error: "Invalid identityResolution" }, 400);
      }
      identityResolution = parsed.data;
    }
    let identityResolutionByRef:
      ReturnType<typeof identityResolutionByRefInput.parse> | undefined;
    if (rawBody.identityResolutionByRef !== undefined) {
      const parsed = identityResolutionByRefInput.safeParse(
        rawBody.identityResolutionByRef
      );
      if (!parsed.success) {
        return c.json({ error: "Invalid identityResolutionByRef" }, 400);
      }
      identityResolutionByRef = parsed.data;
    }
    try {
      const userId = c.get("userId") as string;
      const scopes = c.get("scopes") as string[];
      // Accept the git-style short id the CLI shows — resolve it to the full uuid.
      const resolvedId = await resolveProposalId(userId, proposalId);
      const ctx = await createHubProtocolCallerContext(userId, scopes);
      const caller = mainProposalsRouter.createCaller(
        ctx as Parameters<typeof mainProposalsRouter.createCaller>[0]
      );
      const approval = (await caller.approve({
        proposalId: resolvedId,
        ...(identityResolution ? { identityResolution } : {}),
        ...(identityResolutionByRef ? { identityResolutionByRef } : {}),
        ...(allowToday ? { allowToday: true } : {}),
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        ...(presence ? { presence } : {}),
      })) as {
        primaryId?: string;
        /** F3: what "allow today" raised the agent's ceiling to. */
        allowedToday?: unknown;
        linked?: number;
        /** A large approval handed to the background job — still applying. */
        queued?: true;
        approvalRun?: unknown;
        identity?: {
          verb: string;
          entityId: string;
          filled?: string[];
          conflicts?: { key: string; kept: unknown; incoming: unknown }[];
        };
        identities?: Array<{
          ref: string;
          verb: string;
          entityId: string;
          filled?: string[];
          conflicts?: { key: string; kept: unknown; incoming: unknown }[];
        }>;
      } | null;
      // Re-fetch so the caller sees the post-execution state in ONE round trip —
      // e.g. a capability.run's data.runResult (success + returned data, or the
      // exact denial reason like "Capability is not approved") — instead of the
      // bare {success:true} the executor itself returns (execution outcome is
      // persisted onto the proposal row, not returned from the mutation call).
      const proposal = await caller
        .get({ proposalId: resolvedId })
        .catch(() => null);
      // The produced / linked row id rides the response: without it a caller
      // that approved a session proposal had to guess the session — and a
      // guess was a second create (the live duplicate pairs, 2026-09-13).
      return c.json(
        {
          success: true,
          proposalId: resolvedId,
          proposal,
          ...(typeof approval?.primaryId === "string"
            ? { primaryId: approval.primaryId }
            : {}),
          ...(typeof approval?.linked === "number"
            ? { linked: approval.linked }
            : {}),
          // identity is not persisted on the proposal row — it has to ride
          // this response or a fill_empty conflict is dropped.
          ...(approval?.identity ? { identity: approval.identity } : {}),
          ...(approval?.identities ? { identities: approval.identities } : {}),
          ...(approval?.allowedToday
            ? { allowedToday: approval.allowedToday }
            : {}),
          // A LARGE approval is applying in the background: `success` means
          // the gates passed and it started, NOT that it finished. The run
          // carries done / total; the proposal stays pending until it ends.
          ...(approval?.queued
            ? { queued: true, approvalRun: approval.approvalRun }
            : {}),
        },
        200
      );
    } catch (err) {
      logger.error({ err, proposalId }, "approveProposal failed");
      const reasonCode =
        err instanceof Error
          ? (err.cause as { reasonCode?: unknown } | undefined)?.reasonCode
          : undefined;
      return c.json(
        {
          error: err instanceof Error ? err.message : "Unknown error",
          // The typed refusal (e.g. PRESENCE_REQUIRED) so a client asks for
          // the proof and retries, without reading the sentence.
          ...(typeof reasonCode === "string" ? { code: reasonCode } : {}),
        },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /proposals/:id/approve-in-app
   * The person's tap inside a trusted app (`proposals.approveInApp`). Never an
   * agent: the same guard as /approve runs first.
   */
  app.post("/proposals/:id/approve-in-app", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    const blocked = rejectAgentReviewer(c, "approve");
    if (blocked) return blocked;
    const proposalId = c.req.param("id");
    const jsonRead = await readJsonBody(c);
    if (!jsonRead.ok) return jsonRead.res;
    const raw = (jsonRead.body ?? {}) as {
      expectedRevision?: unknown;
      comment?: unknown;
    };
    if (
      typeof raw.expectedRevision !== "number" ||
      !isExpectedRevision(raw.expectedRevision)
    ) {
      return c.json(
        { error: "expectedRevision (the revision you showed) is required" },
        400
      );
    }
    if (raw.comment !== undefined && typeof raw.comment !== "string") {
      return c.json({ error: "Invalid comment (string)" }, 400);
    }
    try {
      const userId = c.get("userId") as string;
      const scopes = c.get("scopes") as string[];
      const resolvedId = await resolveProposalId(userId, proposalId);
      const ctx = await createHubProtocolCallerContext(userId, scopes);
      const caller = mainProposalsRouter.createCaller(
        ctx as Parameters<typeof mainProposalsRouter.createCaller>[0]
      );
      await caller.approveInApp({
        proposalId: resolvedId,
        expectedRevision: raw.expectedRevision,
        ...(raw.comment !== undefined ? { comment: raw.comment } : {}),
      });
      const proposal = await caller
        .get({ proposalId: resolvedId })
        .catch(() => null);
      return c.json({ success: true, proposalId: resolvedId, proposal }, 200);
    } catch (err) {
      logger.error({ err, proposalId }, "approveInApp failed");
      const reasonCode =
        err instanceof Error
          ? (err.cause as { reasonCode?: unknown } | undefined)?.reasonCode
          : undefined;
      return c.json(
        {
          error: err instanceof Error ? err.message : "Unknown error",
          ...(typeof reasonCode === "string" ? { code: reasonCode } : {}),
        },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /proposals/:id/reject
   * Reject a pending proposal. Delegates to the canonical `proposals.reject`
   * tRPC mutation so behavior is identical to the in-app reject flow.
   *
   * NOTE: unlike /approve and /revert, reject is INTENTIONALLY not guarded
   * against agent credentials — rejection only prevents a pending change from
   * landing, so it carries no self-approval / undo risk. (An agent auto-rejecting
   * its own proposals is a no-op, not a governance bypass.)
   */
  app.post("/proposals/:id/reject", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    const proposalId = c.req.param("id");
    const jsonRead = await readJsonBody(c);
    if (!jsonRead.ok) return jsonRead.res;
    const rejectBody = (jsonRead.body ?? {}) as {
      reason?: unknown;
      reasonCode?: unknown;
      expectedRevision?: unknown;
    };
    // The revision the person saw, as on /approve: a request revised since is
    // refused, never rejected unseen. An older client names none.
    if (!isExpectedRevision(rejectBody.expectedRevision)) {
      return c.json({ error: EXPECTED_REVISION_INVALID }, 400);
    }
    const expectedRevision = rejectBody.expectedRevision;
    const reason =
      typeof rejectBody.reason === "string" ? rejectBody.reason : undefined;
    const reasonCode =
      typeof rejectBody.reasonCode === "string"
        ? rejectBody.reasonCode
        : undefined;
    try {
      const userId = c.get("userId") as string;
      const scopes = c.get("scopes") as string[];
      const resolvedId = await resolveProposalId(userId, proposalId);
      const ctx = await createHubProtocolCallerContext(userId, scopes);
      const caller = mainProposalsRouter.createCaller(
        ctx as Parameters<typeof mainProposalsRouter.createCaller>[0]
      );
      // reasonCode validated against PROPOSAL_REJECTION_REASONS by the
      // reject procedure's zod enum; an unknown value is rejected there.
      const refusal = {
        proposalId: resolvedId,
        reason,
        reasonCode: reasonCode as
          (typeof PROPOSAL_REJECTION_REASONS)[number] | undefined,
      };
      // An app's person token that holds only the in-app right refuses in its
      // lane (`rejectInApp`), bound to what the person saw. Every other caller
      // needs `proposal.reject`, as before.
      if (refusesWithATap()) {
        if (expectedRevision === undefined) {
          return c.json(
            { error: "expectedRevision (the revision you showed) is required" },
            400
          );
        }
        await caller.rejectInApp({ ...refusal, expectedRevision });
      } else {
        await caller.reject({
          ...refusal,
          ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        });
      }
      return c.json({ success: true, proposalId: resolvedId }, 200);
    } catch (err) {
      logger.error({ err, proposalId }, "rejectProposal failed");
      return c.json(refusalBody(err), httpStatusForTrpcError(err));
    }
  });

  /**
   * POST /proposals/:id/items/:itemRef/reject and /restore
   * Drop (and undo the drop of) ONE item of a pending proposal: how a pod app
   * keeps or drops one candidate of a prospect list without deciding the
   * whole batch. Delegates to the canonical `proposals.rejectItem` /
   * `restoreItem` tRPC mutations, so the review authority (the person's
   * review ladder, an agent key only on its own work) and the key's fences
   * (`proposal.reject` on the proposal's own space or project) are the
   * in-pod door's, unchanged.
   */
  const proposalItemDoor = async (
    c: Context<any, any>,
    act: "reject" | "restore"
  ) => {
    const proposalId = c.req.param("id")!;
    const itemRef = c.req.param("itemRef")!;
    let reason: string | undefined;
    let reasonCode: string | undefined;
    let expectedRevision: number | undefined;
    if (act === "reject") {
      const jsonRead = await readJsonBody(c);
      if (!jsonRead.ok) return jsonRead.res;
      const body = (jsonRead.body ?? {}) as Record<string, unknown>;
      reason = typeof body.reason === "string" ? body.reason : undefined;
      reasonCode =
        typeof body.reasonCode === "string" ? body.reasonCode : undefined;
      if (!isExpectedRevision(body.expectedRevision)) {
        return c.json({ error: EXPECTED_REVISION_INVALID }, 400);
      }
      expectedRevision = body.expectedRevision;
    }
    try {
      const userId = c.get("userId") as string;
      const scopes = c.get("scopes") as string[];
      const resolvedId = await resolveProposalId(userId, proposalId);
      const ctx = await createHubProtocolCallerContext(userId, scopes);
      const caller = mainProposalsRouter.createCaller(
        ctx as Parameters<typeof mainProposalsRouter.createCaller>[0]
      );
      if (act === "reject") {
        // reasonCode is checked against PROPOSAL_ITEM_REJECTION_REASONS by
        // the procedure's zod enum.
        await caller.rejectItem({
          proposalId: resolvedId,
          itemRef,
          reason,
          reasonCode: reasonCode as
            (typeof PROPOSAL_ITEM_REJECTION_REASONS)[number] | undefined,
          ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        });
      } else {
        await caller.restoreItem({ proposalId: resolvedId, itemRef });
      }
      return c.json({ success: true, proposalId: resolvedId, itemRef }, 200);
    } catch (err) {
      logger.error(
        { err, proposalId, itemRef, act },
        "proposal item door failed"
      );
      return c.json(refusalBody(err), httpStatusForTrpcError(err));
    }
  };

  app.post("/proposals/:id/items/:itemRef/reject", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    // The key's decision right first, before any read (as the in-pod door's
    // first statement); the procedure then bounds it to the proposal's own
    // space, project or object (assertCanReviewProposal).
    try {
      assertMayDecideProposal("reject", "reject");
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Forbidden" },
        httpStatusForTrpcError(err)
      );
    }
    return proposalItemDoor(c, "reject");
  });

  app.post("/proposals/:id/items/:itemRef/restore", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    // The key's decision right first, before any read (as the in-pod door's
    // first statement); the procedure then bounds it to the proposal's own
    // space, project or object (assertCanReviewProposal).
    try {
      assertMayDecideProposal("reject", "restore");
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Forbidden" },
        httpStatusForTrpcError(err)
      );
    }
    return proposalItemDoor(c, "restore");
  });

  /**
   * POST /proposals/:id/items/:itemRef/revert
   * Undo ONE applied item of an approved cleanup pack. Delegates to the
   * canonical `proposals.revertItem` tRPC mutation. A human review action like
   * the whole-proposal revert: an agent credential is refused before any read.
   */
  app.post("/proposals/:id/items/:itemRef/revert", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    const blocked = rejectAgentReviewer(c, "revert");
    if (blocked) return blocked;
    // The key's decision right first, before any read (as the in-pod door's
    // first statement); the procedure then bounds it to the proposal's own
    // space, project or object.
    try {
      assertMayDecideProposal("approve", "undo");
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Forbidden" },
        httpStatusForTrpcError(err)
      );
    }
    const proposalId = c.req.param("id");
    const itemRef = c.req.param("itemRef");
    try {
      const userId = c.get("userId") as string;
      const scopes = c.get("scopes") as string[];
      const resolvedId = await resolveProposalId(userId, proposalId);
      const ctx = await createHubProtocolCallerContext(userId, scopes);
      const caller = mainProposalsRouter.createCaller(
        ctx as Parameters<typeof mainProposalsRouter.createCaller>[0]
      );
      const result = await caller.revertItem({
        proposalId: resolvedId,
        ref: itemRef,
      });
      return c.json({ success: true, ...result }, 200);
    } catch (err) {
      logger.error({ err, proposalId, itemRef }, "revertProposalItem failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  // ── OpenAPI metadata for the typed dev-loop gate door ────────────────────
  registerOpenApi(app, {
    method: "post",
    path: "/proposals/dev-approval",
    tags: ["Proposals"],
    summary: "File a dev-loop human gate (plan or deploy approval)",
    description:
      "The typed door for the server-side dev loop's two stops: `dev.plan_approval` " +
      "before the agent writes code, `dev.deploy_approval` before it ships a verified " +
      "commit. Files a normal governed proposal against the FOCUS SESSION, so it " +
      "inherits the `proposal.created` push (with its `synap://open/proposal/<id>` " +
      "deep link), the `sessionId` provenance FK and every review surface. " +
      "APPROVAL ONLY RECORDS THE DECISION on the session — the pod never runs " +
      "`gateCommand` / `deployCommand`; the agent polls and acts on its own machine.",
    request: {
      body: DevApprovalRequestSchema,
    },
    responses: {
      200: {
        description: "The filed gate proposal",
        schema: DevApprovalResponseSchema,
      },
      400: {
        description: "Unknown `type`, or a payload the type's schema rejects",
        schema: ErrorSchema,
      },
      403: { description: "Missing scope", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  /**
   * POST /proposals/dev-approval
   *
   * The TYPED dev-loop gate door — this is what the CLI/agent calls, not the
   * free-form POST /proposals below. The generic door validates nothing, so a
   * producer that misspells `planMarkdown` files a proposal that renders an
   * empty review body and stamps an empty session, with both halves reporting
   * success. Here the payload is parsed against the type's own zod schema and a
   * bad one is a 400 at the door.
   *
   * ROUTE ORDERING — verified, not assumed. Hono matches in registration order,
   * so a static path registered AFTER a matching param route loses to it. The
   * POST routes above are all TWO segments (`/proposals/:id/approve`,
   * `/revert`, `/reject`), which cannot match this ONE-segment path, and there
   * is no single-segment `POST /proposals/:id`. So this position is safe today.
   * If a `POST /proposals/:id` is ever added, it MUST go below this line or it
   * will swallow `dev-approval` as an id.
   */
  app.post("/proposals/dev-approval", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    const body = (await c.req.json()) as {
      type?: string;
      workspaceId?: string | null;
      projectId?: string | null;
      channelId?: string;
      sourceMessageId?: string;
      payload?: unknown;
    };
    if (!body.type || !(body.type in DEV_APPROVAL_SCHEMAS)) {
      return c.json(
        {
          error:
            `Unknown dev approval type. Expected one of: ` +
            `${DEV_PLAN_APPROVAL_TYPE}, ${DEV_DEPLOY_APPROVAL_TYPE}.`,
        },
        400
      );
    }
    const workspaceId = getConfinedWorkspace(c, body.workspaceId) ?? null;
    const agentUserId = (c.get("agentUserId") as string | undefined) ?? null;
    try {
      const result = await createDevApprovalProposal({
        type: body.type as DevApprovalType,
        payload: body.payload,
        // The HUMAN, never the agent. `userId` is the pod user the proposal is
        // filed FOR — the reviewer the workspace notification path tells, and
        // the OWNER FLOOR subject (`subjectUserId`, 0248). Hub REST's auth
        // middleware already splits the two (`userId` = the key's linked human,
        // `agentUserId` = the acting principal), so `agentUserId ?? userId`
        // here addressed the gate to the agent that raised it: a workspace-
        // scoped dev approval then notified NOBODY, because the only recipient
        // was the machine waiting on the answer. Attribution is unaffected —
        // it rides `agentUserId` below and `data.sourceId` in the service.
        userId: c.get("userId") as string,
        workspaceId,
        projectId: body.projectId ?? null,
        agentUserId,
        channelId: body.channelId ?? null,
        sourceMessageId: body.sourceMessageId ?? null,
      });
      return c.json(result);
    } catch (err) {
      // A zod parse failure is the caller's bug, not the server's — return it as
      // a 400 with the field-level message so the agent can fix its payload
      // instead of retrying an identical malformed body against a 500.
      if (err && typeof err === "object" && "issues" in err) {
        return c.json(
          {
            error: `Invalid ${body.type} payload: ${
              err instanceof Error ? err.message : String(err)
            }`,
          },
          400
        );
      }
      logger.error({ err }, "createDevApprovalProposal failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  /**
   * POST /proposals
   * Create a new proposal on behalf of an agent.
   */
  app.post("/proposals", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    const body = (await c.req.json()) as {
      workspaceId?: string | null;
      agentUserId?: string;
      channelId?: string;
      targetType: string;
      targetId: string;
      proposalType: string;
      data: Record<string, unknown>;
      summary?: string;
      sessionId?: string;
      sourceMessageId?: string;
    };
    if (
      !body.targetType ||
      !body.targetId ||
      !body.proposalType ||
      !body.data
    ) {
      return c.json(
        {
          error: "targetType, targetId, proposalType, and data are required",
        },
        400
      );
    }
    // A proposal whose approval changes WHO MAY ACT (a credential, a
    // membership, a role, an exposure: `ACCESS_DOORS`) is never filed from
    // caller data (review of #1197). Its executor applies what the row
    // carries (`app/connect`'s access, `agent/connect`'s key and requests),
    // so a row filed here could name one principal on its card and act on
    // another, or skip the asking door's own rules (frozen ask, no nagging).
    // Each is filed by its own door (`requestAccess`, the consent, the app's
    // and the AI's ask, `requestWorkspaceJoin`, the membership and key
    // routers), none of which comes through here.
    if (ACCESS_DOORS.has(`${body.targetType}/${body.proposalType}`)) {
      return c.json(
        {
          error:
            "A change to who may act is asked through its own door, never filed as a proposal here.",
          code: "CREDENTIAL_PROPOSAL_NOT_FILED_HERE",
        },
        403
      );
    }
    // A request whose TYPE picks the executor that runs it (a send, a
    // provider call, a capability run) is filed only on the target that
    // executor reads: filed on another, its card would say one thing and its
    // approval run another.
    body.targetType =
      REQUEST_TYPE_TARGET_ALIASES[body.proposalType]?.[body.targetType] ??
      body.targetType;
    const typeTarget = REQUEST_TYPE_TARGET[body.proposalType];
    if (typeTarget !== undefined && body.targetType !== typeTarget) {
      return c.json(
        {
          error: `A ${body.proposalType} request is filed on a ${typeTarget} target only.`,
          code: "REQUEST_TYPE_TARGET_MISMATCH",
        },
        400
      );
    }
    // Item 3 Part 3: confine a bound service key to its workspace before the write.
    let workspaceId = getConfinedWorkspace(c, body.workspaceId) ?? null;
    const ctxAgentUserId = c.get("agentUserId") as string | undefined;
    // A key limited to spaces files only what its governed door would have
    // filed for it: this door never passes the gate, so rung 0 runs here
    // (access/fenced-proposal.ts, issue 314a6554). Every other key: unchanged.
    const grant = getRequestGrant();
    if (isFencedGrant(grant)) {
      if (!isUuid(body.targetId)) {
        return c.json({ error: "targetId must be a UUID" }, 400);
      }
      // Its proposals are its own agent's: it names no other.
      if (body.agentUserId && body.agentUserId !== ctxAgentUserId) {
        return c.json(
          { error: "agentUserId must be this key's own agent" },
          403
        );
      }
      const verdict = await fencedProposalVerdict(
        {
          targetType: body.targetType,
          targetId: body.targetId,
          proposalType: body.proposalType,
          workspaceId,
          data: body.data,
        },
        grant!
      );
      if (!verdict.ok) {
        return c.json(
          { error: verdict.error, code: verdict.code },
          verdict.status
        );
      }
      workspaceId = verdict.workspaceId;
    }
    try {
      // A request is filed where its target is kept, whatever space the body
      // names, by a caller who may read it (their person and their key's grant).
      const place = await proposalTargetSpace({
        targetType: body.targetType,
        proposalType: body.proposalType,
        targetId: body.targetId,
        action: inferProposalAction(body.proposalType),
        data: body.data,
        workspaceId,
        userId: c.get("userId") as string,
      });
      if (!place.ok) {
        return c.json({ error: place.error, code: place.code }, place.status);
      }
      // A key bound to one space files nothing outside it.
      const bound = c.get("keyWorkspaceId");
      if (bound && place.workspaceId !== bound) {
        return c.json(
          {
            error: "This key does not reach the space this target is kept in.",
            code: "PROPOSAL_TARGET_OUTSIDE_KEY",
          },
          403
        );
      }
      workspaceId = place.workspaceId;
      const resolvedAgentUserId = body.agentUserId ?? ctxAgentUserId;
      // TWO principals, never one. `userId` is the HUMAN the proposal is filed
      // for — the recipient of the `proposal.created` notification and the
      // owner-floor subject (`subjectUserId`, 0248). It used to fall back to
      // the agent, which addressed every workspace-scoped agent proposal to the
      // machine that raised it: the human was never told a gate was waiting.
      const userId = c.get("userId") as string;
      // The ACTING principal — attribution, not subject. Derived explicitly so
      // `createdBy` and `data.sourceId` keep the agent that this door has always
      // written (the principal `proposal-source-id-principal` documents for the
      // agent doors) rather than moving with the corrected `userId`.
      const actingPrincipalId = resolvedAgentUserId ?? userId;
      const action = inferProposalAction(body.proposalType);
      // The session the body names, when it is this person's, else the header's.
      const sessionId = (await sessionOfWrite(c, body.sessionId)) ?? null;
      const isRequestShaped =
        typeof body.data.requestId === "string" &&
        typeof body.data.targetType === "string" &&
        typeof body.data.changeType === "string";
      const { proposal } = await createEventBackedProposal({
        userId,
        workspaceId,
        targetType: body.targetType,
        targetId: body.targetId,
        proposalType: body.proposalType,
        action,
        source: "intelligence",
        summary: body.summary,
        agentUserId: resolvedAgentUserId ?? null,
        createdBy: actingPrincipalId,
        threadId: body.channelId ?? null,
        sourceMessageId: body.sourceMessageId ?? null,
        sessionId,
        data: isRequestShaped
          ? {
              ...body.data,
              source: body.data.source ?? "agent",
              sourceId: body.data.sourceId ?? actingPrincipalId,
            }
          : {
              ...body.data,
              source: "agent",
              sourceId: actingPrincipalId,
              changeType: action,
              ...(body.summary ? { summary: body.summary } : {}),
            },
      });
      return c.json({
        id: proposal.id,
        status: "pending",
        workspaceId: proposal.workspaceId ?? null,
      });
    } catch (err) {
      // A proposal its approval would refuse (the one filing check): the
      // caller's error, answered with its sentence and code, not a failure.
      const refused = filingRefusalOf(err);
      if (refused) {
        logger.info(
          {
            reasonCode: refused.reasonCode,
            targetType: body.targetType,
            proposalType: body.proposalType,
          },
          "createProposal refused at filing: it cannot apply"
        );
        return c.json(
          { error: refused.message, code: refused.reasonCode },
          400
        );
      }
      logger.error({ err }, "createProposal failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });
}

function inferProposalAction(proposalType: string): string {
  const parts = proposalType.split(".");
  return parts[1] || parts[0] || "update";
}
