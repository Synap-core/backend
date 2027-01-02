/**
 * Misc Wire Codecs — Hub Protocol REST schemas for less-trafficked routes:
 * - mcp-servers
 * - agent-users
 * - terminal logs
 * - vault requests
 * - capture (cluster-tabs / structure / execute)
 * - events
 * - workspaces
 */

import { z } from "@hono/zod-openapi";

import { RAW_SOURCE_MAX_CHARS } from "../../../../services/capture-agent/capture-narrative.js";
import {
  workspaceChoiceSchema,
  workspaceDecisionRecordSchema,
} from "../../../../lib/workspace-decision.js";
import { uuidQueryParam } from "./_openapi.js";
import { SOURCE_ROOT_ID_PATTERN } from "../../../../import/import-stable-identity.js";
import { IMPORT_ENGINES } from "../../../../import/import-engines.js";

/**
 * Optional original-input descriptor carried with a proposal-first graph
 * capture. It is proposal provenance only: approval does not materialize it as
 * a shared source entity or document. Keeping the payload bounded lets review
 * and retry surfaces retain the exact prompt/input without a schema migration.
 * The bound is `RAW_SOURCE_MAX_CHARS` — the SAME constant `submitCaptureGraph`
 * truncates to, so this door rejects exactly what that door would have clipped.
 */
export const CaptureGraphRawSourceSchema = z
  .object({
    rawText: z.string().max(RAW_SOURCE_MAX_CHARS).optional(),
    sourceUrl: z.string().url().max(4_096).optional(),
    label: z.string().trim().min(1).max(512).optional(),
    mimeType: z.string().max(256).optional(),
    hash: z.string().max(256).optional(),
    idempotencyKey: z.string().max(200).optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.rawText !== undefined ||
      value.sourceUrl !== undefined ||
      value.label !== undefined,
    "rawText, sourceUrl, or label is required"
  )
  .openapi("CaptureGraphRawSource");

// ── MCP servers ─────────────────────────────────────────────────────────────

/** Wire shape of an approved MCP server (read-only — IS subset). */
export const WireMcpServerSchema = z
  .object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    description: z.string().nullable().optional(),
    approved: z.boolean(),
    enabled: z.boolean(),
    transport: z.string().nullable().optional(),
  })
  .openapi("McpServer");

/** GET /mcp-servers query. */
export const ListMcpServersQuerySchema = z
  .object({
    workspaceId: uuidQueryParam.optional(),
  })
  .openapi("ListMcpServersQuery");

// ── Agent users ─────────────────────────────────────────────────────────────

/** One live connection of an agent (`liveAgentConnections`) — per computer. */
export const AgentConnectionSchema = z
  .object({
    keyId: z.string(),
    instanceId: z.string().nullable(),
    instanceLabel: z.string().nullable(),
    displayName: z.string(),
    createdAt: z.string(),
    lastUsedAt: z.string().nullable(),
  })
  .openapi("AgentConnection");

/** Wire shape of an agent user row (subset — what the hub returns to IS). */
export const WireAgentUserSchema = z
  .object({
    id: z.string(),
    name: z.string().nullable().optional(),
    agentMetadata: z.record(z.string(), z.unknown()).nullable().optional(),
    role: z.string().nullable().optional(),
    /** How the pod reaches this agent (`resolveAgentReach`). */
    reach: z.enum(["pod", "dispatch", "pull"]).optional(),
    /** The dispatch binding (`resolveAgentBinding`); `error` when broken. */
    binding: z
      .object({
        toolId: z.string().nullable(),
        provider: z.string().nullable(),
        supports: z
          .object({
            push: z.boolean(),
            inputRequired: z.boolean(),
            cancel: z.boolean(),
          })
          .nullable(),
        error: z.object({ code: z.string(), message: z.string() }).optional(),
      })
      .nullable()
      .optional(),
    /** `?mine=1` only: the agent's live connections, one per computer. */
    connections: z.array(AgentConnectionSchema).optional(),
  })
  .passthrough()
  .openapi("AgentUser");

/** GET /agent-users query. */
export const ListAgentUsersQuerySchema = z
  .object({
    workspaceId: uuidQueryParam.optional(),
    parentUserId: z
      .string()
      .optional()
      .describe(
        "Filter agents by agentMetadata.parentAgentId — used by orchestrators to discover their personalities."
      ),
  })
  .openapi("ListAgentUsersQuery");

/** What an agent can be assigned to (`ASSIGNMENT_TARGETS`, route.ts). */
export const AgentAssignmentTargetTypeSchema = z
  .enum(["playbook", "profile", "project", "workspace"])
  .openapi("AgentAssignmentTargetType");

/** GET /agent-users/assignments query. */
export const AgentAssignmentQuerySchema = z
  .object({
    targetType: AgentAssignmentTargetTypeSchema,
    targetId: z.string().uuid(),
  })
  .openapi("AgentAssignmentQuery");

/** GET /agent-users/assignments — the caller's own assignment on a target. */
export const AgentAssignmentReadSchema = z
  .object({
    assignment: z
      .object({
        agentUserId: z.string(),
        agentName: z.string().nullable(),
        assignedAt: z.string(),
      })
      .nullable()
      .describe(
        "The agent YOU assigned to this target (one per person per target), or null when you assigned none."
      ),
  })
  .openapi("AgentAssignmentRead");

/** PUT /agent-users/{agentUserId}/assignment body. */
export const SetAgentAssignmentBodySchema = z
  .object({
    target: z.object({
      type: AgentAssignmentTargetTypeSchema,
      id: z.string().uuid(),
    }),
    assigned: z
      .boolean()
      .describe(
        "true = this agent takes the target's work (replaces the agent you had on it); false = remove this agent from it."
      ),
  })
  .openapi("SetAgentAssignmentBody");

/** PUT /agent-users/{agentUserId}/assignment response. */
export const SetAgentAssignmentResultSchema = z
  .object({
    assigned: z.boolean(),
    agentUserId: z.string(),
    target: z.object({
      type: AgentAssignmentTargetTypeSchema,
      id: z.string(),
    }),
    replaced: z
      .string()
      .nullable()
      .describe(
        "The agent this assignment replaced on the target (yours), or null."
      ),
  })
  .openapi("SetAgentAssignmentResult");

const AgentAssignmentRefusalCodeSchema = z.enum([
  "PERSON_ONLY",
  "NOT_OWNER",
  "NOT_FOUND",
  "TARGET_NOT_FOUND",
  "GRANT_DENIED",
]);

/**
 * A refused assignment read or write: the sentence and its machine code, as
 * `code` (what the SDK maps into its typed failure) and `reasonCode` (the
 * pod's refusal field), always the same value.
 */
export const AgentAssignmentRefusalSchema = z
  .object({
    error: z.string(),
    code: AgentAssignmentRefusalCodeSchema.optional(),
    reasonCode: AgentAssignmentRefusalCodeSchema.optional(),
  })
  .openapi("AgentAssignmentRefusal");

// ── Terminal logs ───────────────────────────────────────────────────────────

export const TerminalServiceSchema = z
  .enum(["api", "intelligence", "realtime", "postgres", "typesense"])
  .openapi("TerminalService");

/** GET /terminal/logs query. */
export const TerminalLogsQuerySchema = z
  .object({
    service: TerminalServiceSchema,
    lines: z.string().optional().describe("Default 50, hard-capped at 500."),
    since: z
      .string()
      .optional()
      .describe("Time window (e.g. '1h', '30m'). Forwarded to docker --since."),
    filter: z
      .string()
      .optional()
      .describe("grep -i pattern applied to output."),
  })
  .openapi("TerminalLogsQuery");

/** GET /terminal/logs response. */
export const TerminalLogsResponseSchema = z
  .object({
    service: z.string(),
    lines: z.number(),
    truncated: z.boolean(),
    output: z.string(),
  })
  .openapi("TerminalLogsResponse");

// ── Vault ──────────────────────────────────────────────────────────────────

/** POST /vault/request request body. */
export const VaultRequestRequestSchema = z
  .object({
    workspaceId: uuidQueryParam.optional(),
    agentUserId: z.string().optional(),
    channelId: z.string().optional(),
    sourceMessageId: z.string().optional(),
    secretType: z
      .string()
      .describe("Secret class (e.g. api_key, oauth_token)."),
    service: z.string().describe("Service the secret unlocks (e.g. github)."),
    purpose: z.string().describe("Human-readable rationale shown to the user."),
    accessLevel: z.string().optional().describe("Defaults to 'read'."),
    ttl: z
      .number()
      .optional()
      .describe("Minutes the grant lives. Defaults to 60."),
    secretId: uuidQueryParam
      .optional()
      .describe(
        "The saved secret to grant, when the agent knows it (the id in its vault:// reference). Omitted: the person's one secret matching service and secretType."
      ),
  })
  .openapi("VaultRequestRequest");

/** POST /vault/request response. */
export const VaultRequestResponseSchema = z
  .object({
    status: z.literal("pending"),
    proposalId: z.string(),
    message: z.string(),
  })
  .openapi("VaultRequestResponse");

// ── Capture ─────────────────────────────────────────────────────────────────

/** POST /capture/cluster-tabs request body. */
export const ClusterTabsRequestSchema = z
  .object({
    tabs: z.array(
      z.object({
        url: z.string(),
        title: z.string(),
        favIconUrl: z.string().optional(),
        tabId: z.number().optional(),
        windowId: z.number().optional(),
      })
    ),
  })
  .openapi("ClusterTabsRequest");

/** POST /capture/cluster-tabs response. */
export const ClusterTabsResponseSchema = z
  .object({
    clusters: z.array(
      z.object({
        name: z.string(),
        icon: z.string(),
        tabs: z.array(
          z
            .object({
              url: z.string(),
              title: z.string(),
              favIconUrl: z.string().optional(),
              tabId: z.number().optional(),
              windowId: z.number().optional(),
            })
            .passthrough()
        ),
      })
    ),
  })
  .openapi("ClusterTabsResponse");

/** POST /capture/structure request body. */
export const CaptureStructureRequestSchema = z
  .object({
    // Optional: when omitted, the route derives the acting user from the
    // API-key principal via resolveActingContext (body.userId ?? authUserId).
    // An explicit value is still honored for trusted on-behalf-of infra calls.
    userId: z.string().optional(),
    // Optional now: a binary input (PDF/photo/docx/audio) can arrive via `file`
    // and be normalized to text by IS's extractor before structuring. At least
    // one of text/file/url must be present (enforced by the refinement below).
    text: z.string().min(1).max(8000).optional(),
    /**
     * Binary/text source normalized to text by IS before structuring. Shape
     * MIRRORS the tRPC capture.structure `file` input (and the IS client's
     * `structure` arg) — `content` is base64/utf8 per `encoding`. Field names
     * must match exactly or the tRPC zod layer strips them on passthrough.
     *
     * @deprecated intake path `capture.file` (person's use: CLI, Raycast,
     *   extension) — a file a person brings belongs to the Library. See
     *   `DEPRECATED_INTAKE_PATHS` (`@synap-core/types/intake-route`) and
     *   docs/decisions/capture-vs-library.md. The agent path (MCP synap_capture / Hub
     *   capture with an agent key) is kept — founder 2026-10-13.
     */
    file: z
      .object({
        content: z.string(),
        mimeType: z.string(),
        filename: z.string().optional(),
        encoding: z.enum(["base64", "utf8"]).optional(),
      })
      .optional(),
    /**
     * @deprecated intake path `capture.url` (person's use: CLI, Raycast, extension) —
     *   a link a person brings belongs to the Library. See `DEPRECATED_INTAKE_PATHS`
     *   (`@synap-core/types/intake-route`) and docs/decisions/capture-vs-library.md.
     *   The agent path (MCP synap_capture / Hub capture with an agent key) is
     *   kept — founder 2026-10-13.
     */
    url: z.string().url().optional(),
    /**
     * @deprecated intake path `capture.html` (person's use: CLI, Raycast, extension) —
     *   a saved page a person brings belongs to the Library. See `DEPRECATED_INTAKE_PATHS`
     *   (`@synap-core/types/intake-route`) and docs/decisions/capture-vs-library.md.
     *   The agent path (MCP synap_capture / Hub capture with an agent key) is
     *   kept — founder 2026-10-13.
     */
    html: z.string().max(50_000).optional(),
    context: z.string().optional(),
    // Optional extraction bias (e.g. lead-capture channel intake hint). Passed
    // through to the tRPC capture.structure procedure → IS structuring call.
    instructions: z.string().max(2000).optional(),
    workspaceId: z.string().uuid().optional(),
    previousEntities: z
      .array(
        z.object({
          tempId: z.string(),
          profileSlug: z.string(),
          title: z.string(),
          description: z.string().optional(),
          properties: z.record(z.string(), z.unknown()).optional(),
        })
      )
      .optional(),
  })
  .refine((b) => Boolean(b.text || b.file || b.url), {
    message: "At least one of `text`, `file`, or `url` is required",
  })
  .openapi("CaptureStructureRequest");

/**
 * The extraction summary the Intelligence Service returns when a `file` input
 * was normalized to text before structuring. Shared by the structure response
 * codec below and (as `file.extractedText`) by the execute request, which is
 * how a caller round-trips the extracted body back so the pod can persist it
 * as the kept document's v1 content.
 *
 * MIRRORS the tRPC `capture.structure` output field of the same name (see
 * `intelligence-client`'s `structure()` return). Declared — not passthrough —
 * because a passthrough record is not a contract: it publishes nothing, and
 * this door dropped `extraction` for exactly that long.
 */
export const CaptureExtractionSchema = z
  .object({
    kind: z.string(),
    extractor: z.string(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    warnings: z.array(z.string()).optional(),
    /** Extracted body text — echo back as `file.extractedText` on execute. */
    text: z.string().optional(),
    /** True when the IS truncated `text`. */
    textTruncated: z.boolean().optional(),
    /**
     * The FILE was not read (e.g. `vision_provider_not_configured`) even though
     * a caption structured — the top-level `degraded` stays false then.
     */
    degraded: z.boolean().optional(),
    degradedReason: z.string().optional(),
  })
  .openapi("CaptureExtraction");

/**
 * POST /capture/structure 200 body — the AI PLAN payload.
 *
 * Loose (`.passthrough()`) on purpose: this route serves TWO dissimilar
 * payloads (an agent gets the ephemeral plan below; a human caller gets the
 * persisted-proposal confirm-mode envelope: status/proposalId/reviewUrl/…),
 * and the plan itself carries additive fields. What the schema DOES pin is the
 * honesty triple the CLI/Raycast/agent doors depend on — `degraded`,
 * `degradedReason` and `extraction` — so it can never again be true that the
 * tRPC door forwards a reason the REST door never declared.
 */
export const CaptureStructureResponseSchema = z
  .object({
    proposals: z.array(z.record(z.string(), z.unknown())).optional(),
    relations: z.array(z.record(z.string(), z.unknown())).optional(),
    followUp: z.unknown().optional(),
    targetWorkspaceId: z.string().nullish(),
    targetWorkspaceName: z.string().nullish(),
    targetWorkspaceReason: z.string().nullish(),
    targetWorkspaceConfidence: z.number().nullish(),
    targetProjectId: z.string().nullish(),
    targetProjectReason: z.string().nullish(),
    targetProjectConfidence: z.number().nullish(),
    /**
     * WHICH of the four project outcomes this run had
     * (`CaptureProjectOutcome`, `@synap-core/types`). Pinned here for the same
     * reason as the honesty triple above: `targetProjectId`/`Reason`/
     * `Confidence` all `null` means "no candidates were ever sent"
     * (`not_offered`) OR "candidates were sent and the model recorded no
     * judgement" (`unstated`) — opposite facts that were byte-identical on the
     * wire. Absent on a degraded run (no structuring happened).
     */
    targetProjectOutcome: z
      .enum(["not_offered", "selected", "declined", "unstated"])
      .nullish(),
    /**
     * WHERE the capture will land — the SOURCE OF TRUTH (`CapturePlacement`,
     * `@synap-core/types`); derive the destination with
     * `deriveWorkspacePlacementView`. `targetWorkspace*` above mixes the AI's
     * pick with a deterministic placement and is kept for older clients.
     * `suggestion.alternatives[].weight` sizes a bar; never render it as a number.
     */
    placement: z
      .object({
        workspaceId: z.string().nullable(),
        workspaceName: z.string().nullable(),
        deterministic: z.boolean(),
        suggestion: z
          .object({
            workspaceId: z.string(),
            workspaceName: z.string(),
            reason: z.string().nullable(),
            alternatives: z.array(
              z.object({
                workspaceId: z.string(),
                workspaceName: z.string(),
                weight: z.number(),
              })
            ),
          })
          .optional(),
      })
      .optional(),
    /** True when the plan came from the degraded fallback path, not a real structuring. */
    degraded: z.boolean().optional(),
    /**
     * WHY it degraded. Either one of the pod's plumbing reasons
     * (`is_auth_error` | `is_invalid_response` | `is_empty_result`), the IS
     * code of a refusal for an AI availability state (`credits_empty`,
     * `account_quota_exceeded`, `llm_budget_exceeded`, …), or — and
     * this is the one that matters — an Intelligence Service extraction reason
     * (`vision_provider_not_configured`, `pdf_scanned_needs_ocr`,
     * `transcription_provider_not_configured`, `unsupported_type`, …). Kept an
     * open string: the IS owns this vocabulary and may add to it, and a closed
     * enum here would turn a NEW honest reason into a validation failure.
     */
    degradedReason: z.string().optional(),
    /**
     * Why it degraded, beside `degradedReason` (which keeps its value):
     * `cause` (`http` | `stream` | `network` | `timeout` | `empty` |
     * `unknown`), the IS `status` when it answered, the structure `attempts`
     * made, `failureClass` — the pod's AI failure class (`quota`,
     * `bad_request`, `upstream`, …) that says whether retrying can help — and
     * `action`, the payer action the IS stated on an account refusal
     * (`top_up` | `upgrade` | `fix_payment` | `raise_limit` | `ask_admin` |
     * `none`).
     * Never the IS body. Open strings: the vocabularies may grow.
     */
    degradedDetail: z
      .object({
        cause: z.string(),
        status: z.number().int().optional(),
        attempts: z.number().int(),
        failureClass: z.string(),
        action: z.string().optional(),
      })
      .optional(),
    /**
     * Degraded only: existing records the raw text names by a strong atom
     * (an email or phone in the text), that the caller may see. CANDIDATES:
     * nothing was linked; link only what the user confirms. `dedupSkipped`
     * says when a lookup failed (then an empty list was not checked).
     */
    mentions: z
      .array(
        z.object({
          entityId: z.string(),
          title: z.string(),
          profileSlug: z.string(),
          signal: z.enum(["email", "phone"]),
        })
      )
      .optional(),
    extraction: CaptureExtractionSchema.optional(),
    /**
     * Caller-state word. `needs_input` — the structurer asked a clarifying
     * question. `not_structured` — structuring degraded; nothing was written,
     * but the raw text survives in `salvagedEntities`. Neither is a receipt
     * status: on both branches no graph was submitted, so there is no
     * `writeReceipt.state` to derive from. A confirm-mode response carries the
     * receipt-derived word instead (`proposed` | `applied` | `partial`), which
     * is why this stays an open string rather than a closed enum.
     */
    status: z.string().optional(),
    /**
     * Human-readable account of a `degraded` outcome, DERIVED from
     * `degradedReason`'s permanence class — never a hardcoded "temporarily
     * unavailable". A configuration state (`vision_provider_not_configured`)
     * reported as an outage is the defect the door-parity tripwire exists for.
     */
    degradedMessage: z.string().optional(),
    /** Whether retrying the identical call could plausibly succeed. */
    degradedRetryable: z.boolean().optional(),
    /**
     * The salvaged raw-text note the degraded path produced, echoed under an
     * explicit name and already `/capture/execute`-shaped, so an agent can file
     * it through the governed door without reconstructing it. Undeclared, zod
     * would let it ride through `.passthrough()` published nowhere and promised
     * to nobody — which is exactly how the honesty triple was lost on this door.
     */
    salvagedEntities: z.array(z.record(z.string(), z.unknown())).optional(),
    /** The re-call protocol, spelled out for an agent caller. */
    nextStep: z.string().optional(),
    /** The clarifying question, when `status` is `needs_input`. */
    pendingQuestion: z.unknown().optional(),
  })
  .passthrough()
  .openapi("CaptureStructureResponse");

/** POST /capture/execute request body. */
export const CaptureExecuteRequestSchema = z
  .object({
    // Optional: derived from the API-key principal when omitted (see above).
    userId: z.string().optional(),
    workspaceId: z.string().uuid().optional(),
    // Optional cross-cutting project lens to file the new entities into. Mirrors
    // the tRPC `capture.execute` input; without this the AI-proposed
    // `targetProjectId` / CLI `--project` is dropped at the REST door.
    projectId: z.string().uuid().nullish(),
    entities: z.array(
      z.object({
        tempId: z.string(),
        profileSlug: z.string(),
        title: z.string(),
        description: z.string().optional(),
        properties: z.record(z.string(), z.unknown()).optional(),
        /**
         * Long-form body. When the document heuristic fires it is materialized
         * into a versioned document (MinIO + document_versions + Typesense) and
         * linked via entity.documentId; otherwise it folds into
         * properties.content.
         */
        content: z.string().optional(),
        existingEntityId: z.string().uuid().optional(),
        // Kind + Facets: role-profiles to attach after the entity materializes.
        // Must match the tRPC capture.execute entity schema exactly or the tRPC
        // zod layer strips it on passthrough. `contextTempId` references another
        // batch entity by tempId.
        facets: z
          .array(
            z.object({
              profileSlug: z.string(),
              status: z.string().optional(),
              properties: z.record(z.string(), z.unknown()).optional(),
              contextTempId: z.string().optional(),
            })
          )
          .optional(),
      })
    ),
    relations: z
      .array(
        z.object({
          sourceTempId: z.string(),
          targetTempId: z.string(),
          relationType: z.string(),
        })
      )
      .optional(),
    /** Explicit placement override from an already-reviewed capture plan. */
    targetWorkspaceId: z.string().uuid().nullish(),
    /** Preserve the original binary source alongside the primary derived entity. */
    keepRaw: z.boolean().optional(),
    /** Base64 source blob, used only when keepRaw is true (max about 5MB binary). */
    file: z
      .object({
        content: z.string().max(7_000_000, "file.content too large (max ~5MB)"),
        mimeType: z.string(),
        filename: z.string().optional(),
        /**
         * The text `/capture/structure` already extracted from THIS file and
         * returned as `extraction.text`. Echoed back so the pod can persist it
         * as the kept document's v1 body.
         *
         * These two fields exist on the tRPC `capture.execute` contract and
         * were the ONLY ones this codec omitted — and because zod STRIPS what
         * it does not declare, extracted text could never round-trip through
         * the REST door. Every CLI/Raycast/agent file capture therefore landed
         * a kept blob with an EMPTY `document_versions.content`, blinding the
         * embedding worker, the retrieval body join and Typesense enrichment,
         * with no error anywhere. Declared, not passthrough, for that reason.
         */
        extractedText: z.string().max(1_000_000).optional(),
        /** Mirrors `extraction.textTruncated`; recorded on the document. */
        extractedTextTruncated: z.boolean().optional(),
      })
      .optional(),
    /** Retry namespace: same key + tempIds links prior entities instead of duplicating. */
    idempotencyKey: z.string().max(200).optional(),
    // Workspace routing (shared with the tRPC capture.execute contract). Forward
    // the AI's structure hints + the caller's mode so this door auto-routes
    // identically to MCP. Without them the capture stays in the ambient workspace.
    workspaceRouting: z.enum(["auto", "ask", "locked"]).optional(),
    aiWorkspaceId: z.string().uuid().nullish(),
    aiWorkspaceConfidence: z.number().nullish(),
    aiWorkspaceReason: z.string().nullish(),
    /**
     * The distribution behind `aiWorkspaceId` (structure's
     * `targetWorkspaceDecision`): decider, model, per-workspace probabilities,
     * candidates. Recorded on the route decision event, never used to place
     * data. Same schema as the tRPC `capture.execute` input (one definition).
     * Before this, zod STRIPPED it here, so a REST capture recorded less than
     * the same capture through MCP.
     */
    aiWorkspaceDecision: workspaceDecisionRecordSchema.nullish(),
    /**
     * What the person did with the destination before saving (derive it with
     * `deriveWorkspacePlacementView`, `@synap-core/types`): `accepted` /
     * `changed` / `removed` / `ignored`. Recorded on the route decision;
     * `changed` with a pinned `targetWorkspaceId` records one capture-time
     * route correction. Same schema as the tRPC input (one definition).
     */
    workspaceChoice: workspaceChoiceSchema.optional(),
    /** The AI-suggested project (advisory only — never auto-linked). */
    aiProjectId: z.string().uuid().nullish(),
    aiProjectConfidence: z.number().nullish(),
    aiProjectReason: z.string().nullish(),
    /**
     * The run session to file this execute into — the `sessionId`
     * `/capture/structure` returned (a degraded salvage included), so the rerun
     * door can find the result. `X-Session-Id` wins; a body handle is honoured
     * only when the caller owns that session.
     */
    sessionId: z.string().uuid().optional(),
    /**
     * The raw text the person captured. Ranks the route suggestions by
     * intent (never stored). Same field as the tRPC `capture.execute` input.
     */
    intentText: z.string().max(4000).optional(),
  })
  .openapi("CaptureExecuteRequest");

/**
 * POST /import/analyze body. Same engine as tRPC `import.analyze`
 * (ImportOrchestrator) — returns operations for preview.
 */
export const ImportRequestSchema = z
  .object({
    userId: z.string().min(1),
    workspaceId: z.string().uuid().optional(),
    source: z.enum(["obsidian", "markdown", "csv", "bookmark"]),
    /** Relation type for cross-references (default "references"). */
    relationType: z.string().min(1).max(64).optional(),
    /**
     * Route items through AI structuring (deep for prose). Default OFF:
     * import is deterministic unless the caller opts in.
     */
    aiStructure: z.boolean().optional().default(false),
    /**
     * How a deep import draws records out of prose (plan 4ad38d8f): `draw`
     * (default) or `units` (segment first, the AI labels each unit). Read
     * only with `aiStructure: true`.
     */
    engine: z.enum(IMPORT_ENGINES).optional(),
    items: z
      .array(
        z.object({
          /** Source-relative path, e.g. "Projects/Launch.md". */
          path: z.string().min(1).max(1024),
          content: z.string().max(200_000),
          /**
           * The space this item goes to (the CLI's `--home-map`). Wins over
           * the AI's pick and a folder match; refused (403) when it is not a
           * space the caller may import into with this key. Omitted: the item
           * follows the request's `workspaceId`, else its folder's space.
           */
          workspaceId: z.string().uuid().optional(),
        })
      )
      .min(1)
      .max(2000),
    sessionId: z.string().uuid().optional(),
    projectId: z.string().uuid().nullish(),
    /** Force mint Import session even when N&lt;2. */
    forceSession: z.boolean().optional(),
    /**
     * Structure + quality only — do not persist import.graph proposal.
     * CLI `--dry-run` and pure previews set this so the inbox is not spammed.
     */
    previewOnly: z.boolean().optional(),
    /**
     * The source root, the same on every run of it (the CLI's id for a folder
     * or vault). Each file then keeps one identity across runs: a re-run skips
     * unchanged files, updates changed ones and reports the missing ones
     * (`reimport` in the answer). Send it only with the whole root.
     */
    sourceRootId: z.string().regex(SOURCE_ROOT_ID_PATTERN).optional(),
  })
  .openapi("ImportRequest");

/**
 * POST /import/apply body — materialize the analyze preview.
 * When `proposalId` is set the stored proposal ops are SSOT (HITL: preview =
 * commit); client `operations` are optional then. Without proposalId,
 * operations (min 1) are required. Do NOT re-send only items (legacy drift).
 */
export const ImportApplyRequestSchema = z
  .object({
    userId: z.string().min(1),
    workspaceId: z.string().uuid().optional(),
    source: z.enum(["obsidian", "markdown", "csv", "bookmark"]),
    operations: z.array(z.record(z.string(), z.unknown())).max(8000).optional(),
    sessionId: z.string().uuid().optional(),
    projectId: z.string().uuid().nullish(),
    idempotencyKey: z.string().max(200).optional(),
    proposalId: z.string().uuid().optional(),
  })
  .refine(
    (v) =>
      (Array.isArray(v.operations) && v.operations.length > 0) ||
      Boolean(v.proposalId),
    {
      message:
        "Either operations (min 1) or proposalId is required (proposal is SSOT for ops when set)",
      path: ["operations"],
    }
  )
  .openapi("ImportApplyRequest");

// ── Events ──────────────────────────────────────────────────────────────────

/** Wire shape of an event-log row. */
export const WireEventSchema = z
  .object({
    id: z.string(),
    type: z.string(),
    subjectType: z.string().nullable().optional(),
    subjectId: z.string().nullable().optional(),
    userId: z.string().nullable().optional(),
    workspaceId: z.string().nullable().optional(),
    data: z.record(z.string(), z.unknown()).optional(),
    timestamp: z.union([z.string(), z.date()]).optional(),
  })
  .passthrough()
  .openapi("Event");

/** GET /events query. */
export const ListEventsQuerySchema = z
  .object({
    userId: z.string(),
    type: z.string().optional(),
    subjectType: z.string().optional(),
    subjectId: z.string().optional(),
    sessionId: z
      .string()
      .optional()
      .describe("A focus session id: only the events that session produced."),
    fromDate: z
      .string()
      .optional()
      .describe("ISO timestamp. Defaults to 7 days ago."),
    toDate: z
      .string()
      .optional()
      .describe("ISO timestamp, inclusive upper bound."),
    limit: z.string().optional().describe("Default 50, hard-capped at 200."),
    offset: z
      .string()
      .optional()
      .describe(
        "Non-negative integer, default 0. Order is timestamp DESC, id DESC; a full page carries `nextOffset`."
      ),
    ungoverned: z
      .enum(["true", "false"])
      .optional()
      .describe(
        "When 'true', return only 'ungoverned AI writes' — agent writes that " +
          "EXECUTED with no proposal behind them (is_agent = true AND " +
          "proposal_id IS NULL, on the .completed event). Governed (auto-approved " +
          "or approved) agent writes carry a proposal id and are excluded."
      ),
  })
  .openapi("ListEventsQuery");

// ── Workspaces ──────────────────────────────────────────────────────────────

/** GET /workspaces response. */
export const ListWorkspacesResponseSchema = z
  .object({
    workspaces: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        entityCount: z
          .number()
          .optional()
          .describe("Live (non-deleted) entity count in this workspace."),
        usedByProjectIds: z
          .array(z.string())
          .optional()
          .describe(
            "Additive INDEX: project ids that use this workspace (project --uses--> workspace). Floored to projects the caller can see. Not an ACL."
          ),
        // ── Install health (A1) — see the projection in rest/workspaces.ts. ──
        provisioningStatus: z
          .string()
          .nullable()
          .optional()
          .describe(
            'Install lifecycle state stamped into settings by the applier. "failed" = a post-workspace layer did not apply; the workspace exists and is usable, and re-running the install resumes it. null/absent = the install completed.'
          ),
        failedStep: z
          .string()
          .nullable()
          .optional()
          .describe(
            'Which install layer failed, e.g. "post-workspace" (capabilities / playbooks / automations / loops / cells).'
          ),
        failedStepError: z
          .string()
          .nullable()
          .optional()
          .describe(
            "A fixed sentence for a failed apply (the raw cause stays in the operator log)."
          ),
      })
    ),
    podEntityCount: z
      .number()
      .optional()
      .describe("Count of pod-scoped entities (workspaceId = null)."),
  })
  .openapi("ListWorkspacesResponse");

/** Eve provider routing policy schema. */
export const EveProviderRoutingSchema = z
  .object({
    mode: z.enum(["local", "provider", "hybrid"]).optional(),
    defaultProvider: z
      .enum(["ollama", "openrouter", "anthropic", "openai"])
      .optional(),
    fallbackProvider: z
      .enum(["ollama", "openrouter", "anthropic", "openai"])
      .optional(),
    providers: z
      .array(
        z.object({
          id: z.enum(["ollama", "openrouter", "anthropic", "openai"]),
          enabled: z.boolean().optional(),
          baseUrl: z.string().optional(),
          defaultModel: z.string().optional(),
        })
      )
      .optional(),
    syncToSynap: z.boolean().optional(),
  })
  .openapi("EveProviderRouting");

/** GET /workspaces/{workspaceId}/eve-provider-routing response. */
export const EveProviderRoutingResponseSchema = z
  .object({
    ok: z.boolean(),
    workspaceId: z.string(),
    eveProviderRouting: EveProviderRoutingSchema.nullable(),
  })
  .openapi("EveProviderRoutingResponse");
