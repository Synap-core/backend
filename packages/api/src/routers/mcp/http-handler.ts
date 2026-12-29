/**
 * MCP HTTP Handler
 *
 * Exposes the Synap Hub Protocol as an MCP (Model Context Protocol) server
 * over HTTP. External agents (Claude Code, Claude Desktop, Cursor, …)
 * can use this endpoint to read/write Synap data with full governance.
 *
 * Protocol: MCP Streamable HTTP. The installed SDK (^1.32.1) declares
 *           LATEST_PROTOCOL_VERSION = "2025-11-25" and negotiates down through
 *           2025-06-18 / 2025-03-26 / 2024-11-05 / 2024-10-07, falling back to
 *           2025-03-26 only when the client sends no version information. This
 *           handler is not pinned to any one revision.
 * Auth:     Hub Protocol API key in Authorization: Bearer <key>. The key may be
 *           minted directly by the pod's own OAuth authorization server (Path B,
 *           `routers/oauth/`) — an unauthenticated request answers 401 with the
 *           RFC 9728 `WWW-Authenticate: Bearer resource_metadata="…"` hop, which
 *           is how claude.ai discovers where to authenticate. Path A (control
 *           plane as AS, proxying to this endpoint) also remains supported.
 *           See MCP-OAUTH-AND-CONNECT-PLAN (team pod).
 * Endpoint: POST /mcp   — JSON-RPC 2.0 request (SSE stream or JSON response)
 *           GET  /mcp   — SSE stream for server-initiated messages
 *           DELETE /mcp — End session
 *
 * Transport: WebStandardStreamableHTTPServerTransport (stateless mode;
 *           `initialize` mints an Mcp-Session-Id, the LAST rung of the
 *           CONVERSATION id — `requestConversationId`)
 * Auth is checked before handing off to the SDK transport.
 *
 * All write tools go through checkPermissionOrPropose() — same governance as
 * any other Hub Protocol caller.
 */

import { runWithPersonGrantOf } from "../../access/person-grant.js";
import { MCP_BATCH_REFUSED } from "./call-fence.js";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { createLogger } from "@synap-core/core";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { apiKeyService } from "../../services/api-keys.js";
import { resolveKeyIdentity } from "../../access/key-identity.js";
import {
  GUEST_REFUSED_MESSAGE,
  isGuestPrincipal,
} from "../../access/guest-containment.js";
import { reportNoPodAccess } from "../../access/pod-access.js";
import {
  checkHubRateLimit,
  type HubRateLimitCause,
} from "../../utils/hub-protocol-rate-limit.js";
import { tools } from "./tools/index.js";
import { toolUntimed } from "./define-tool.js";
import { effectiveToolCall } from "./call-tool-name.js";
import {
  DEADLINE_HEADER,
  type HubGuardExemption,
  parseClientDeadlineMs,
  REQUEST_TIMEOUT,
  runGuarded,
  TOO_MANY_IN_FLIGHT,
  UNCOUNTED_KEY_TYPES,
} from "../../middleware/hub-request-guard.js";
import { createMCPServer, groundingBudgetBytes } from "./index.js";
import { readAiAvailabilityFor } from "../../services/ai-availability/read.js";
import { aiAvailabilityAgentLine } from "../../services/ai-availability/for-agents.js";
import { resolveUiRendererFromDb } from "./ui-tools.js";
import { loadKeyToolAccess } from "./tool-access.js";
import { resolveIssuer } from "../oauth/config.js";
import {
  db,
  projects,
  workspaceMembers,
  workspaces,
  eq,
  inArray,
  runWithProbeWrites,
  runWithActingAgent,
  runWithCallingKey,
  runWithGrant,
  runWithClientKey,
  runWithClientName,
  runWithRunReport,
  getRequestRunReport,
  clientKeyForApiKey,
  requestConversationId,
  CONVERSATION_HEADER,
  CONVERSATION_CWD_HEADER,
  CONVERSATION_META_KEY,
  CONVERSATION_CWD_META_KEY,
  PROCESS_HEADER,
  PROCESS_META_KEY,
  RUNNER_STATE_HEADER,
  RUNNER_STATE_META_KEY,
  runWithReportedModel,
  MODEL_HEADER,
  MODEL_PROVIDER_HEADER,
  MODEL_META_KEY,
  MODEL_PROVIDER_META_KEY,
  isProbeApiKey,
} from "@synap/database";
import { CLIENT_HEADER } from "@synap-core/types/agents";
import { reportRunnerState } from "../../services/focus-sessions/session-runners.js";
import {
  fencedProcessesAmong,
  withFencedHeader,
} from "../../services/focus-sessions/run-fence.js";
import {
  loadEntityUsage,
  usageByWorkspace,
} from "../../services/discover/usage-aggregate.js";
import { podScopeForInstructions } from "../../services/pod-purpose/pod-purpose.js";

/** Workspaces named individually before collapsing to a summary count. */
const GROUNDING_WS_LIMIT = 12;

/** Appended to "…and N more" when it fits: where each space's purpose is. */
export const ORIENT_POINTER = " — `orient` lists each space's purpose";

/**
 * Build a LIVE grounding snapshot for the authed user so the MCP `instructions`
 * arrive pre-grounded (the model knows the user's pod shape without having to
 * call synap_orient first). Best-effort; never throws (a hiccup must not block
 * the session).
 *
 * WHY THIS CARRIES IDs AND ENTITY COUNTS (2026-07-24, from live dogfood):
 * this previously emitted workspace NAMES only, and collapsed to a bare count
 * above 8 ("15 workspaces (operational domains)"). A real pod with 15
 * workspaces therefore told the model NOTHING actionable — no names, no ids —
 * so a write could not be aimed at a specific workspace without a separate
 * orient round-trip, and an agent that guessed wrote to the wrong place. That
 * is exactly what happened: a session had to RETRY to land prospects in "CRM".
 *
 * So: emit `name (id, N entities)`, ACTIVE (non-empty) workspaces first, and
 * state the write rule explicitly. Ranking by entity count also stops a pod
 * whose structure runs ahead of its content (10 empty workspaces) from burying
 * the 2-3 live ones — the model sees where work actually happens.
 */
/**
 * Render the grounding sentence. Pure (no DB) so the formatting rules that
 * actually matter — ids present, busiest first, the cap, the write rule — are
 * unit-testable without mocking three queries. Exported for tests only.
 */
export function formatGrounding(
  projPart: string,
  workspacesWithCounts: ReadonlyArray<{ id: string; name: string; n: number }>,
  /**
   * Byte ceiling (`groundingBudgetBytes()`). Whole workspace entries are
   * dropped, busiest kept, overflow disclosed; "" when not even the rules fit.
   */
  maxBytes = Number.POSITIVE_INFINITY
): string {
  // Busiest first: where the user actually works leads, empty scaffolds trail.
  const ranked = [...workspacesWithCounts].sort(
    (a, b) => b.n - a.n || a.name.localeCompare(b.name)
  );
  const emptyNote = ranked.some((w) => w.n === 0)
    ? " 0-entity spaces are empty scaffolds; prefer an active one unless the user names it."
    : "";
  // Concept prose lives in the reflexes + lenses skill; grounding carries the
  // live facts and the one rule a model applies to them.
  const rules =
    ` Pin workspaceId only on purpose; writes: kind + roles as facets;` +
    ` a session's space comes from its playbook, subject, parent session, project or your focus.`;

  for (let n = Math.min(ranked.length, GROUNDING_WS_LIMIT); n >= 0; n--) {
    const shown = ranked.slice(0, n);
    const hidden = ranked.length - shown.length;
    const list = shown
      .map((w) => `${w.name} (${w.id}, ${w.n} entities)`)
      .join("; ");
    const more = hidden > 0 ? `${n > 0 ? " " : ""}…and ${hidden} more` : "";
    // "Spaces" is the user's word (concepts.md, N1); `workspaceId` is the param.
    const render = (tail: string) =>
      `${projPart}Spaces (workspaceId), busiest first: ${list}${more}${tail}.${emptyNote}${rules}`;
    // Where the hidden spaces' purposes are — ONLY when it costs no named
    // space: a live id outranks a pointer (live pod 2026-09-28: 4 B spare, so
    // the pointer would have cost Brand Library its line).
    if (hidden > 0) {
      const pointed = render(ORIENT_POINTER);
      if (Buffer.byteLength(pointed) <= maxBytes) return pointed;
    }
    const out = render("");
    if (Buffer.byteLength(out) <= maxBytes) return out;
  }
  return "";
}

/** Exported for the usage-aggregate parity test only. */
export async function buildGrounding(
  userId: string,
  /** The pod's purpose line, which leads the instructions and so takes room. */
  scopeLine?: string,
  /** The standing-rules pointer line, which comes before the grounding. */
  pointerLine?: string
): Promise<string | undefined> {
  try {
    const memberRows = await db
      .select({ workspaceId: workspaceMembers.workspaceId })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.userId, userId));
    const wsIds = memberRows.map((r) => r.workspaceId);
    // Best-effort project names — grounding is cheap (one extra query, no join).
    // Projects lead: the work the person has going.
    const projRows = await db
      .select({ name: projects.name })
      .from(projects)
      .where(eq(projects.userId, userId));
    const projNames = projRows.map((p) => p.name).filter(Boolean);
    // AI not available leads (one line, only then): an agent that knows it
    // points the person at it instead of retrying. Best-effort like the rest.
    const aiLine = await readAiAvailabilityFor(userId)
      .then((view) => aiAvailabilityAgentLine(view))
      .catch(() => "");
    const projPart =
      (aiLine ? `${aiLine} ` : "") +
      (projNames.length === 0
        ? ""
        : projNames.length <= 6
          ? `Projects: ${projNames.join(", ")}. `
          : `${projNames.length} projects. `);
    if (wsIds.length === 0) {
      if (!projPart) return undefined;
      return `${projPart}No workspaces yet. Tools default to pod-wide scope.`;
    }
    const wsRows = await db
      .select({ id: workspaces.id, name: workspaces.name })
      .from(workspaces)
      .where(inArray(workspaces.id, wsIds));
    const named = wsRows.filter((w) => Boolean(w.name));
    if (named.length === 0) {
      if (!projPart) return undefined;
      return `${projPart}No workspaces yet. Tools default to pod-wide scope.`;
    }

    // Counts via the shared usage aggregate (live vs empty scaffold).
    const counts = usageByWorkspace(
      await loadEntityUsage({ userId, workspaceIds: wsIds })
    );

    return (
      formatGrounding(
        projPart,
        named.map((w) => ({ ...w, n: counts.get(w.id)?.count ?? 0 })),
        groundingBudgetBytes(undefined, scopeLine, pointerLine)
      ) || undefined
    );
  } catch {
    return undefined;
  }
}

// ── Auth helper ───────────────────────────────────────────────────────────────

/**
 * Derive the MCP scopes a validated key actually grants, from the key's OWN
 * `scope` column (schema: `api_keys.scope`, text[] — singular, which is why a
 * grep for `.scopes` found nothing here).
 *
 * Before this, the HTTP door handed every authenticated key a hardcoded
 * `["mcp.read","mcp.write"]` (index.ts), so `requireScope()` could never fail
 * over HTTP and a read-only key silently got write. That was privilege
 * inflation, not data loss — governance still forces agent writes to propose —
 * but the key's own scopes are the authority and must be honoured.
 *
 * Equivalences below are NOT invented: adapter.ts:61-72 already declares
 * `mcp.read ⇒ hub-protocol.read` and `mcp.write ⇒ hub-protocol.read+write` when
 * translating outward to Hub Protocol. This reads that same equivalence inward.
 * `data.read`/`data.write` ("Read/Write entities, documents, relations" —
 * api-keys.ts schema) cover exactly what the MCP tools expose, and are what the
 * workspace-settings and connections UIs actually mint. `hub-protocol.admin` is
 * documented as full entity/workspace control, so it implies both.
 *
 * Deliberately NOT a fallback-to-full: a key whose scope array grants none of
 * these gets NEITHER mcp scope and its tool calls fail closed via
 * requireScope() — which is the point of the fix.
 */
export function deriveMcpScopes(keyScopes: string[] | null): string[] {
  const has = (s: string) => (keyScopes ?? []).includes(s);
  const admin = has("hub-protocol.admin");
  const out: string[] = [];
  if (admin || has("mcp.read") || has("hub-protocol.read") || has("data.read"))
    out.push("mcp.read");
  if (
    admin ||
    has("mcp.write") ||
    has("hub-protocol.write") ||
    has("data.write")
  ) {
    // A writer is implicitly a reader — mirrors adapter.ts's outward mapping,
    // where mcp.write expands to hub-protocol.read + hub-protocol.write.
    if (!out.includes("mcp.read")) out.push("mcp.read");
    out.push("mcp.write");
  }
  return out;
}

function extractBearer(authHeader: string | null): string | null {
  if (!authHeader) return null;
  const m = authHeader.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

/**
 * The RFC 9728 discovery hop.
 *
 * An unauthenticated MCP request must answer 401 WITH
 * `WWW-Authenticate: Bearer resource_metadata="<issuer>/.well-known/oauth-protected-resource"`.
 * That header is the ONLY thing that tells claude.ai where to begin OAuth — a
 * bare 401 just reads as "denied" and the connector cannot self-configure. It is
 * what makes Path B (pod-as-authorization-server, no control plane) reachable at
 * all; the CP's own /mcp has emitted it since Path A.
 *
 * `resolveIssuer()` returns null when the pod has no canonical PUBLIC_URL, in
 * which case we emit a bare 401 rather than advertise a malformed discovery URL.
 */
function jsonRpcError(id: unknown, code: number, message: string) {
  const issuer = resolveIssuer();
  return Response.json(
    { jsonrpc: "2.0", id, error: { code, message } },
    {
      status: 401,
      ...(issuer
        ? {
            headers: {
              "WWW-Authenticate": `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource"`,
            },
          }
        : {}),
    }
  );
}

/**
 * A NON-auth JSON-RPC error — HTTP 429, NO `WWW-Authenticate`.
 *
 * The auth `jsonRpcError` above emits the RFC 9728 discovery hop, which
 * claude.ai reads as "your token is bad, re-authenticate". Rate limiting is NOT
 * an auth failure, so it must NOT carry that header: a rate-limited client
 * should BACK OFF, not bounce into OAuth. This also breaks a live cascade — the
 * CP proxy treats ANY pod 401 on a proxied call as a stale key and REVOKES the
 * grant (connect-mcp), so a rate-limit-as-401 would silently disconnect a
 * healthy connection and force re-authorization. A 429 is passed through, not
 * mistaken for a dead key.
 */
function jsonRpcRateLimited(
  id: unknown,
  message: string,
  wait?: { retryAfter: number; limit: number; windowMs: number }
) {
  // With a known wait, say it twice: `Retry-After` (seconds, RFC 9110) for
  // HTTP clients and `error.data.retryAfter` for JSON-RPC readers. Without it
  // a client guesses, and the bridge guessed 15 minutes for a 60-second window.
  return Response.json(
    {
      jsonrpc: "2.0",
      id,
      error: {
        code: -32000,
        message,
        ...(wait ? { data: { ...wait, scope: "key" } } : {}),
      },
    },
    {
      status: 429,
      ...(wait ? { headers: { "Retry-After": String(wait.retryAfter) } } : {}),
    }
  );
}

const logger = createLogger({ module: "mcp-http" });

/**
 * A key over its in-flight limit (`middleware/hub-request-guard.ts`): 429 like
 * the burst cap, never a 401, with `Retry-After: 1` (a slot frees when one of
 * the key's running requests finishes).
 */
function jsonRpcInFlightLimited(id: unknown, limit: number) {
  return Response.json(
    {
      jsonrpc: "2.0",
      id,
      error: {
        code: -32000,
        message: `This key already has ${limit} requests running on the pod. Wait for one to finish, then retry.`,
        data: { code: TOO_MANY_IN_FLIGHT, limit, scope: "key", retryAfter: 1 },
      },
    },
    { status: 429, headers: { "Retry-After": "1" } }
  );
}

/**
 * A request past the guard's timeout: 503. The top-level `code` is what the
 * 5xx egress door keeps (`middleware/error-egress.ts`); the work may finish.
 */
function jsonRpcTimedOut(id: unknown, timeoutMs: number) {
  return Response.json(
    {
      jsonrpc: "2.0",
      id,
      code: REQUEST_TIMEOUT,
      error: {
        code: -32000,
        message: `The pod did not answer within ${Math.round(timeoutMs / 1000)} s. The work may still finish: check before retrying a write.`,
        data: { code: REQUEST_TIMEOUT, timeoutMs },
      },
    },
    { status: 503 }
  );
}

/**
 * The exemption of one MCP `tools/call`, from the tool's definition
 * (`toolUntimed`: its `untimed`, or `openWorldHint`). A failed read is not
 * hidden: it is logged, and the call is guarded like any other.
 */
function mcpCallExemption(
  toolName: string | undefined,
  args: Record<string, unknown>
): HubGuardExemption | null {
  if (!toolName) return null;
  try {
    return toolUntimed(toolName, args);
  } catch (err) {
    logger.warn({ err }, "could not read the MCP tool definitions");
    return null;
  }
}

/** The wait a `checkHubRateLimit` refusal carries (its TRPCError `cause`). */
function hubRateLimitWait(
  err: unknown
): { retryAfter: number; limit: number; windowMs: number } | undefined {
  const cause = (err as { cause?: Partial<HubRateLimitCause> } | null)?.cause;
  if (!cause || typeof cause.resetIn !== "number") return undefined;
  return {
    retryAfter: Math.max(1, Math.ceil(cause.resetIn)),
    limit: cause.limit ?? 0,
    windowMs: cause.windowMs ?? 0,
  };
}

/**
 * A valid key whose principal may not use MCP at all (a guest, below). This is
 * neither an auth failure (401 → try again with a new key) nor a rate limit
 * (429 → back off). 403, no `WWW-Authenticate` header: retrying auth would not
 * fix this.
 */
function jsonRpcForbidden(id: unknown, message: string) {
  return Response.json(
    { jsonrpc: "2.0", id, error: { code: -32001, message } },
    { status: 403 }
  );
}

// ── Hono app ──────────────────────────────────────────────────────────────────

const mcpHttpApp = new Hono();

/**
 * GET /mcp — Two roles depending on Accept header:
 *   - Accept: text/event-stream  → SSE stream for server-initiated messages (spec 2025-03-26)
 *   - Any other Accept           → Capabilities manifest (backward-compat discovery)
 *
 * The SDK transport handles the SSE branch. For non-SSE clients we fall through
 * to the legacy JSON manifest so existing integrations keep working.
 */
mcpHttpApp.get("/", async (c) => {
  const accept = c.req.header("accept") ?? "";

  if (accept.includes("text/event-stream")) {
    // SSE branch — hand off to the transport (no auth required per spec for GET)
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // stateless
    });
    // GET/SSE is stream-establishment only (no auth/userId per spec); still carry
    // BOTH lenses so the stream's scope matches the POST tool-call path. No
    // MCP Apps renderer lookup here: with no authed user there is no one to
    // resolve a renderer FOR, so this server serves no UI (default seam).
    const server = createMCPServer(
      c.req.query("workspaceId") ?? undefined,
      undefined,
      undefined,
      c.req.query("projectId") ?? undefined
    );
    await server.connect(transport);
    return transport.handleRequest(c.req.raw);
  }

  // Legacy JSON capabilities manifest — no auth required
  const toolList = await tools.list();
  return c.json({
    name: "Synap",
    version: "1.0.0",
    description:
      "Synap workspace data — search entities, documents, channels, memory. All writes are governed by workspace AI policy.",
    capabilities: [
      "tools/list",
      "tools/call",
      "resources/list",
      "resources/read",
      "prompts/list",
      "prompts/get",
    ],
    auth: {
      type: "bearer",
      description:
        "Generate a Hub Protocol API key in Synap workspace settings → Intelligence → API Keys",
    },
    toolCount: toolList.length,
  });
});

/**
 * POST /mcp — JSON-RPC 2.0 endpoint for MCP messages (spec 2025-03-26).
 *
 * If the client sends Accept: text/event-stream the SDK transport streams the
 * response as an SSE event. Otherwise it returns a single JSON-RPC response.
 * Both paths are handled transparently by WebStandardStreamableHTTPServerTransport.
 *
 * Auth is validated here before the SDK sees the request. On auth failure we
 * return a JSON-RPC error directly so MCP clients surface a useful message.
 *
 * Each request gets its own transport instance (stateless mode; the
 * Mcp-Session-Id minted at initialize is read as the conversation id only).
 */
/** What a revoked (disconnected) key's holder is told — the way back included. */
export const MCP_KEY_DISCONNECTED_MESSAGE =
  "This key was disconnected. Run `synap init` to reconnect.";

mcpHttpApp.post("/", async (c) => {
  // ── 1. Auth ──────────────────────────────────────────────────────────────
  const token = extractBearer(c.req.header("authorization") ?? null);
  if (!token) {
    return jsonRpcError(
      null,
      -32600,
      "Missing Authorization: Bearer <hub-protocol-api-key>"
    );
  }

  const keyRecord = await apiKeyService.validateApiKey(token);
  if (!keyRecord || !keyRecord.userId) {
    // A key that WAS issued and then revoked (Disconnect) says so, with the
    // way back; an unknown key stays generic — only the plaintext's holder
    // can learn it was revoked.
    return jsonRpcError(
      null,
      -32600,
      (await apiKeyService.isRevokedKey(token))
        ? MCP_KEY_DISCONNECTED_MESSAGE
        : "Invalid or expired API key"
    );
  }

  // ── 1b. Per-key burst cap (300 req/min, hub-protocol-rate-limit.ts) ──────
  try {
    checkHubRateLimit(keyRecord.id, "mcp");
  } catch (err) {
    const wait = hubRateLimitWait(err);
    return jsonRpcRateLimited(
      null,
      wait
        ? `Rate limit exceeded for this key. Retry after ${wait.retryAfter}s.`
        : "Rate limit exceeded. Please slow down.",
      wait
    );
  }

  // ── 2. Hand off to the SDK transport ─────────────────────────────────────
  // A new server + transport per request is correct for stateless mode.
  // The SDK server already has all tool/resource/prompt handlers registered
  // via createMCPServer() — we only replace the transport layer.
  // Pre-parse body so the transport doesn't have to consume the stream twice.
  let parsedBody: unknown;
  try {
    parsedBody = await c.req.json();
  } catch {
    return Response.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      },
      { status: 400 }
    );
  }
  // A JSON-RPC BATCH is refused. The SDK transport would dispatch every
  // request in an array, and the per-message reads below (`initialize`, the
  // conversation `_meta`, the refusals in the tools/call door) are written for
  // ONE message. MCP removed batching in protocol 2025-06-18 (audit F4).
  if (Array.isArray(parsedBody)) {
    return Response.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: MCP_BATCH_REFUSED },
      },
      { status: 400 }
    );
  }

  // THE CONVERSATION IDENTITY. The transport stays stateless, but `initialize`
  // MINTS an `Mcp-Session-Id` (the SDK stamps it on the response), which the
  // client MUST echo on every later request of that connection — one Claude
  // Code tab, one claude.ai chat connection. A stateless transport never
  // validates it (SDK 1.29 `validateSession` returns early), so nothing is
  // held in memory and no request is refused for lacking one; we READ it as
  // the conversation half of the client key (`clientKeyForApiKey`). Without
  // any conversation id the request is its own per-call run (D1).
  const isInitialize =
    (parsedBody as { method?: string } | null)?.method === "initialize";
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: isInitialize ? () => randomUUID() : undefined,
    // Always a JSON answer, never an SSE stream, whatever the client's Accept.
    // It also DROPS request-related notifications (`list_changed` from
    // `synap_load_skill`): `synap_call_tool` runs an unlocked tool instead.
    enableJsonResponse: true,
  });
  // A LOCAL agent's client (the synap stdio bridge) names its OWN conversation
  // (`X-Synap-Conversation`, e.g. `claude-code:<id>`) — the one a person can
  // reopen; it outranks `_meta["live.synap/conversation"]`, which outranks the
  // transport id.
  const meta = (
    parsedBody as { params?: { _meta?: Record<string, unknown> } } | null
  )?.params?._meta;
  const metaString = (k: string) => {
    const v = meta?.[k];
    return typeof v === "string" ? v : undefined;
  };
  const conversationId = requestConversationId(
    c.req.header(CONVERSATION_HEADER),
    metaString(CONVERSATION_META_KEY),
    isInitialize ? undefined : c.req.header("mcp-session-id")
  );

  // Agent-key identity remap — via the ONE door `resolveKeyIdentity`
  // (access/key-identity.ts), mirroring the Hub REST auth middleware. The DATA
  // FLOOR (`effectiveUserId`) is the operator when the key carries a linkedUserId
  // (so the agent reads the user's second brain), while the agent itself is
  // tracked as `agentUserId` — derived from the principal's `userType === 'agent'`
  // — so WRITES still route through the governance membrane (propose, never
  // auto-apply as the operator). The `isAgent` bit lets the tools/call door's
  // attribution check ADMIT an agent principal instead of keying off the
  // delegation fact.
  const { effectiveUserId, agentUserId, isAgent, grant } =
    await resolveKeyIdentity(keyRecord);

  // ── 2a. Guest containment: a guest never uses MCP (reads OR writes). The
  // data floor is `effectiveUserId`, so that is the principal judged.
  if (await isGuestPrincipal(effectiveUserId, c.req.raw)) {
    return jsonRpcForbidden(
      (parsedBody as { id?: unknown } | null)?.id ?? null,
      GUEST_REFUSED_MESSAGE
    );
  }
  // Pod-access floor, report mode (B1, access/pod-access.ts).
  await reportNoPodAccess(effectiveUserId, c.req.raw, "mcp");

  // ── 2b/2c. The attribution hard-reject and the W1 grant fence run in the
  // tools/call door (`call-fence.ts`, via `createMCPServer`), which every tool
  // call reaches whatever the body's shape — not here on one parsed object.

  // Optional scoping from the URL: ?workspaceId= (workspace lens) and
  // ?projectId= (project focus lens). Both narrow tool calls; orthogonal.
  const defaultWorkspaceId = c.req.query("workspaceId") ?? undefined;
  const defaultProjectId = c.req.query("projectId") ?? undefined;
  // `?sessionId=` USED TO BE READ HERE as an out-of-band scope hint, threaded
  // through four files to the executor. Nothing ever set it — MCP server URLs
  // are registered once per client, so the value was permanently `undefined`,
  // and a grep across the whole monorepo (CP, CLI, docs, configs) found zero
  // producers. Session attribution is now derived server-side from the caller's
  // open sessions, with an optional `sessionId` ARGUMENT on the three write
  // doors as the disambiguator — which is also what MCP's own SEP-2567 points
  // at ("server-minted handles passed as ordinary tool arguments") after it
  // removed transport-level session state.
  //
  // Live grounding is only consumed by the client at the `initialize` handshake
  // (it lands in the server's `instructions`). Fetch it ONLY for initialize — a
  // tools/call request would otherwise pay 2 DB queries for instructions no one
  // re-reads. (Stateless mode rebuilds the server per request, hence the gate.)
  // What this pod is for (R4) leads the instructions: read at initialize
  // only, best-effort (a failed read says "unset", today's words).
  const scopeLine = isInitialize
    ? (await podScopeForInstructions()).line
    : undefined;
  // "N standing rules apply to you", for an agent the pod sends rules to: the
  // standing read, under the key's grant. It never throws (a failed or refused
  // read says nothing), so it never fails the handshake.
  const pointerLine = isInitialize
    ? await runWithGrant(grant, () =>
        runWithPersonGrantOf(effectiveUserId, async () => {
          const { standingPointerFor } =
            await import("../../services/knowhow/standing-delivery.js");
          return standingPointerFor({
            agentUserId,
            personUserId: effectiveUserId,
            workspaceId: defaultWorkspaceId,
          });
        })
      )
    : undefined;
  const grounding = isInitialize
    ? await buildGrounding(effectiveUserId, scopeLine, pointerLine)
    : undefined;
  // An ENTRY key's instructions name only the tools it lists (V1 D4). Read at
  // initialize only — the one request whose `instructions` a client reads.
  // A failed read fails the handshake rather than guessing a profile.
  const instructionsProfile =
    isInitialize && (await loadKeyToolAccess(keyRecord.id)).profile === "entry"
      ? "entry"
      : "full";
  const server = createMCPServer(
    defaultWorkspaceId,
    effectiveUserId,
    grounding,
    defaultProjectId,
    agentUserId,
    // The validated key's OWN scopes — never the process-global MCP_SCOPES env
    // var, which is meaningless per-key over HTTP.
    deriveMcpScopes(keyRecord.scope),
    // SERVICE-KEY CONFINEMENT: a bound `service` key is positively pinned to its
    // workspace. Threaded into the executor so `resolveConfinedWorkspace` (the
    // SAME primitive the REST door uses) 403s a bound key that targets another
    // workspace and pins pod-wide calls to the bound ws. Non-service/unbound
    // keys (`keyWorkspaceId == null`) pass through unchanged.
    keyRecord.keyType,
    keyRecord.workspaceId,
    // The key's MCP tool profile (V1 D4) narrows what tools/list advertises.
    keyRecord.id,
    instructionsProfile,
    // MCP Apps: the renderers bound on the `mcp-app` surface for this user.
    // Resolved per request — no cross-request cache, so a new/revoked binding
    // shows up on the very next tools/list.
    resolveUiRendererFromDb,
    // The key as the tools/call door judges it: attribution + W1 grant fence.
    {
      grant,
      keyType: keyRecord.keyType,
      linkedUserId: keyRecord.linkedUserId,
      isAgent,
    },
    // R4: what this pod is for, first in the instructions.
    scopeLine,
    pointerLine
  );
  await server.connect(transport);

  // Request write facts: D8 probe key, D6 agent principal, C1 calling client
  // (key + conversation — what keeps two conversations' writes and focus out
  // of each other's, even on one shared agent key).
  const mcpCall = () =>
    runWithProbeWrites(isProbeApiKey(keyRecord), () =>
      runWithActingAgent(agentUserId, () =>
        // B7: the calling key, recorded on every proposal this request files.
        runWithCallingKey(keyRecord.id, () =>
          runWithClientKey(
            clientKeyForApiKey(keyRecord, conversationId),
            () =>
              // 0389: the model and provider the client says it runs on.
              runWithReportedModel(
                c.req.header(MODEL_HEADER) ?? metaString(MODEL_META_KEY),
                c.req.header(MODEL_PROVIDER_HEADER) ??
                  metaString(MODEL_PROVIDER_META_KEY),
                () =>
                  // 0497: what a worker's run says about itself (its session,
                  // its live runs, its end), parsed once.
                  runWithRunReport(
                    (name) => c.req.header(name),
                    async () => {
                      // 0384: what the runner says it is doing, recorded off the request path.
                      void reportRunnerState({
                        personId: effectiveUserId,
                        agentUserId: agentUserId ?? null,
                      });
                      // 0510: the worker's poll names its live runs; the
                      // reply names those that were replaced.
                      const fenced = fencedProcessesAmong(
                        getRequestRunReport()?.running
                      );
                      // W1: the key's grant bounds every write gate and scoped read below.
                      const res = await runWithGrant(grant, () =>
                        // Team roles: and its person's role (0597, step 3).
                        runWithPersonGrantOf(effectiveUserId, () =>
                          // K2 W3b: which client this is, for the standing stamp.
                          runWithClientName(c.req.header(CLIENT_HEADER), () =>
                            transport.handleRequest(c.req.raw, { parsedBody })
                          )
                        )
                      );
                      return withFencedHeader(res, await fenced);
                    }
                  )
              ),
            c.req.header(CONVERSATION_CWD_HEADER) ??
              metaString(CONVERSATION_CWD_META_KEY),
            c.req.header(PROCESS_HEADER) ?? metaString(PROCESS_META_KEY),
            c.req.header(RUNNER_STATE_HEADER) ??
              metaString(RUNNER_STATE_META_KEY)
          )
        )
      )
    );

  // The Hub request guard (`middleware/hub-request-guard.ts`): a call still
  // running after 30 s answers 503 REQUEST_TIMEOUT, and a key already running
  // 32 calls gets 429. A long-poll tool, a model call and an open-world tool
  // are never timed out. A `synap_call_tool` call is judged, and labelled, by
  // the tool it runs (`effectiveToolCall`), as the tools/call door does.
  const rpc = parsedBody as {
    id?: unknown;
    method?: string;
    params?: { name?: unknown; arguments?: unknown };
  } | null;
  const called =
    rpc?.method === "tools/call"
      ? effectiveToolCall(rpc.params?.name, rpc.params?.arguments)
      : undefined;
  const toolName = typeof called?.name === "string" ? called.name : undefined;
  const rpcId = rpc?.id ?? null;
  return runGuarded(
    {
      key: UNCOUNTED_KEY_TYPES.has(keyRecord.keyType) ? null : keyRecord.id,
      route: `MCP ${rpc?.method ?? "?"}${toolName ? ` ${toolName}` : ""}`,
      exemption: mcpCallExemption(toolName, called?.args ?? {}),
      // The caller's budget (the control plane's hop): a timed call answers
      // before it, a guarded write answers `pending` (write-requests.ts).
      clientDeadlineMs: parseClientDeadlineMs(c.req.header(DEADLINE_HEADER)),
      signal: c.req.raw.signal,
    },
    () => mcpCall(),
    {
      timedOut: (ms) => jsonRpcTimedOut(rpcId, ms),
      busy: (limit) => jsonRpcInFlightLimited(rpcId, limit),
    }
  );
});

/**
 * DELETE /mcp — End session (spec 2025-03-26, optional).
 *
 * In stateless mode there is no session to terminate, but the spec says
 * servers SHOULD support this method. We hand it to a fresh transport which
 * will return 200 OK per the spec.
 */
mcpHttpApp.delete("/", async (c) => {
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });
  const server = createMCPServer();
  await server.connect(transport);
  return transport.handleRequest(c.req.raw);
});

export { mcpHttpApp };
