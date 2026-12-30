/**
 * MCP Server for Synap
 *
 * Model Context Protocol server that exposes Synap's entity system
 * to external AI tools (Clawd.bot, Claude Desktop, etc.)
 *
 * This server runs as a standalone process or can be integrated into the API.
 */

import {
  maskResourceResult,
  maskToolResult,
  runMaskedExit,
} from "../../access/hidden-fields.js";
import { createLogger } from "@synap-core/core";
import { isLabPod, LAB_POD_LINE } from "@synap/shared-utils";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
  McpError,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { runWithConnectionSpace } from "@synap/database";
import { loadSkillPackagesFromDisk } from "../hub-protocol/rest/skills.js";
import { resolveSkillDoor } from "../../services/capability-briefs/resolve-skill-door.js";
import { resources } from "./resources/index.js";
import { tools } from "./tools/index.js";
import { prompts } from "./prompts/index.js";
import { filterToolsForAccess, visibleToolNames } from "./tool-profiles.js";
import { loadKeyToolAccess } from "./tool-access.js";
import { CALL_TOOL_NAME } from "./call-tool-name.js";
import { resolveDispatch, withInputSchemaOnError } from "./call-tool.js";
import { doorToolName } from "./tool-guidance.js";
import { canonicalToolName } from "./define-tool.js";
import { ENTRY_REFLEX_PROSE } from "./entry-instructions.js";
import { runWithCallNotices, withCallNotices } from "./call-notices.js";
import { withToolCallLog } from "./tool-call-log.js";
import {
  RUNNER_HEADER,
  recordWorkerServed,
} from "../../services/worker-served.js";
import {
  MCP_CALL_REFUSED_CODE,
  resourceReadRefusal,
  runFenceRefusal,
  toolCallRefusal,
  type McpCallPrincipal,
} from "./call-fence.js";
import { refusalWithRequest } from "./refusal-request.js";
import {
  NO_UI_RENDERER,
  listUiResources,
  readUiResource,
  withToolUiMeta,
  type UiRendererLookup,
} from "./ui-tools.js";
import { SYNAP_MCP_ICONS, SYNAP_WEBSITE_URL } from "../../brand-icons.js";
import { parseTenantPodHost } from "@synap-core/types/tenancy";
import { POD_SCOPE_UNSET_LINE } from "@synap-core/types/pod-purpose";

const logger: any = createLogger({ module: "mcp-server" });

/**
 * The title an MCP client shows for this pod's connector (founder, 2026-11-04):
 * "Synap · <pod name>", so two pods connected to one client read apart. The pod
 * name is the one the Control Plane gave it, read from its public host
 * (PUBLIC_URL) by the one naming rule (`parseTenantPodHost`,
 * `@synap-core/types/tenancy`): `<name>.pod.synap.live` and the legacy
 * `pod.<name>.synap.live` both name `<name>`. The pod stores no other name. A
 * pod whose host carries no Synap Cloud name (self-hosted, local, no or a
 * malformed PUBLIC_URL) is plain "Synap".
 */
export function mcpServerTitle(
  publicUrl: string | undefined = process.env.PUBLIC_URL
): string {
  const url = publicUrl?.trim();
  const name =
    url && URL.canParse(url)
      ? parseTenantPodHost(new URL(url).hostname)?.name
      : undefined;
  return name ? `Synap · ${name}` : "Synap";
}

/**
 * Create and configure MCP server.
 *
 * @param defaultWorkspaceId — when supplied (e.g. from ?workspaceId= in the HTTP
 *   URL), the server injects it into every tool call that accepts workspaceId
 *   but didn't receive one explicitly. This lets the CLI register a
 *   workspace-scoped MCP URL so Claude Code stays focused on one workspace.
 */
// Minimal inline fallback — ONLY used if skills/synap/reflexes.md is missing on
// disk at boot (e.g. a deploy image that didn't COPY skills/). Kept to one
// sentence deliberately: the real prose lives in reflexes.md (the SSOT).
const REFLEX_PROSE_FALLBACK =
  "You are connected to the user's Synap pod — their sovereign personal data brain. Read what you can name directly (`synap_get_*`); call `synap_ask` before non-trivial tasks for what you cannot (`detail:'sources'` runs no model), and `synap_capture` after learning something durable.";

/**
 * Derive the reflex prose from `skills/synap/reflexes.md` — the canonical
 * source (see the file's own "Canonical source" header) — instead of
 * hand-duplicating it here. Strips the markdown title and the canonical-source
 * blockquote, keeping the body. Runs once at module init; never per-request.
 */
function loadReflexProse(): string {
  try {
    const packages = loadSkillPackagesFromDisk();
    const reflexFile = packages
      ?.find((pkg) => pkg.slug === "synap")
      ?.files.find((f) => f.path === "reflexes.md");
    if (!reflexFile)
      throw new Error("skills/synap/reflexes.md not found on disk");
    return reflexFile.content
      .split("\n")
      .filter((line) => !line.startsWith("## ") && !line.startsWith("> "))
      .join("\n")
      .trim();
  } catch (err) {
    logger.warn(
      { err },
      "reflexes.md unavailable — falling back to inline reflex prose (deploy image likely missing skills/)"
    );
    return REFLEX_PROSE_FALLBACK;
  }
}

const REFLEX_PROSE = loadReflexProse();

/**
 * Ceiling for the MCP `instructions` field — reflexes (reflexes.md), the
 * standing-rules pointer line and the live grounding, composed. Claude Code
 * keeps 4,096 characters of a server's instructions (code.claude.com/docs/en/mcp,
 * "For MCP server authors"; founder decision, 25 Dec 2026). Codex advises a
 * self-contained first 512 characters, and the reflexes lead. Measured in BYTES,
 * which is stricter than a client's character count. A client that cuts anyway
 * must lose grounding first, so it comes last. Pinned by
 * `instructions-budget.test.ts`.
 */
export const INSTRUCTIONS_BUDGET_BYTES = 4096;

const SEPARATOR = "\n\n";

/**
 * Which reflexes a connection gets: `entry` keys (V1 D4) get the entry-worded
 * text (`entry-instructions.ts`), every other key the full `reflexes.md`.
 */
export type InstructionsProfile = "entry" | "full";

function reflexProseFor(profile: InstructionsProfile): string {
  return profile === "entry" ? ENTRY_REFLEX_PROSE : REFLEX_PROSE;
}

/**
 * The reflexes with this pod's purpose line first (R4, `podScopeText`): the
 * line replaces the reflexes' first sentence (`POD_SCOPE_UNSET_LINE`, today's
 * words), so what the pod is for is the first thing every client keeps. No
 * line (unset purpose, a static copy) = the reflexes as written.
 */
export function reflexProseWithScope(
  profile: InstructionsProfile,
  scopeLine?: string
): string {
  const prose = reflexProseFor(profile);
  // A lab pod says so once, last (UI loop D1); no other pod's text changes.
  const lab = isLabPod() ? `\n\n${LAB_POD_LINE}` : "";
  if (!scopeLine || scopeLine === POD_SCOPE_UNSET_LINE) return `${prose}${lab}`;
  return `${
    prose.startsWith(POD_SCOPE_UNSET_LINE)
      ? `${scopeLine}${prose.slice(POD_SCOPE_UNSET_LINE.length)}`
      : `${scopeLine} ${prose}`
  }${lab}`;
}

/**
 * Bytes left for grounding once the reflexes (with the pod's purpose line) and
 * the standing pointer line are placed. With no profile, against the LONGER of the two texts, so a
 * grounding fitted to it fits either one (the HTTP door fits grounding
 * before it reads the key's profile).
 */
export function groundingBudgetBytes(
  profile?: InstructionsProfile,
  scopeLine?: string,
  pointerLine?: string
): number {
  const prose = (["full", "entry"] as const)
    .filter((p) => profile === undefined || p === profile)
    .map((p) => Buffer.byteLength(reflexProseWithScope(p, scopeLine)))
    .reduce((a, b) => Math.max(a, b), 0);
  const pointer = pointerLine ? Buffer.byteLength(SEPARATOR + pointerLine) : 0;
  return Math.max(
    0,
    INSTRUCTIONS_BUDGET_BYTES - prose - pointer - Buffer.byteLength(SEPARATOR)
  );
}

/**
 * The pod's purpose line first, then the reflexes (most important first), the
 * standing-rules pointer line when there is one, then the live grounding when
 * it fits.
 */
export function composeInstructions(
  grounding?: string,
  profile: InstructionsProfile = "full",
  scopeLine?: string,
  pointerLine?: string
): string {
  const prose = reflexProseWithScope(profile, scopeLine);
  const head = pointerLine ? `${prose}${SEPARATOR}${pointerLine}` : prose;
  if (
    grounding &&
    Buffer.byteLength(grounding) <=
      groundingBudgetBytes(profile, scopeLine, pointerLine)
  ) {
    return `${head}${SEPARATOR}${grounding}`;
  }
  return head;
}

export const SYNAP_INSTRUCTIONS = composeInstructions();

export function createMCPServer(
  defaultWorkspaceId?: string,
  sessionUserId?: string,
  grounding?: string,
  defaultProjectId?: string,
  /**
   * The acting agent's own userId, when `sessionUserId` is a remapped operator
   * (agent-key linkedUserId flow). Threaded to writes so governance proposes
   * instead of auto-applying as the operator. Undefined for operator keys.
   */
  agentUserId?: string,
  /**
   * The validated API key's OWN scopes, derived by the HTTP door
   * (`deriveMcpScopes` in http-handler.ts). When supplied, they are the
   * authority and MCP_SCOPES is never consulted — the env var is a
   * process-global and cannot describe a per-key grant.
   *
   * Undefined ONLY on the stdio/dev path (and the unauthenticated GET/SSE
   * stream-establishment branch, which cannot execute tools in production —
   * both handlers below hard-fail without a sessionUserId/MCP_USER_ID).
   */
  apiKeyScopes?: string[],
  /**
   * SERVICE-KEY CONFINEMENT: the authenticating key's `keyType` and workspace
   * binding (`keyWorkspaceId`), from the HTTP door. Threaded into the executor
   * so a bound `service` key is positively pinned to its workspace via the
   * shared `resolveConfinedWorkspace` primitive — the SAME confinement the Hub
   * REST door applies. Undefined/null for non-service or unbound keys →
   * legacy passthrough (no behavior change).
   */
  keyType?: string | null,
  keyWorkspaceId?: string | null,
  /**
   * The authenticating key's id, from the HTTP door. When set, `tools/list`
   * is narrowed to the key's tool profile (`tool-profiles.ts`) and
   * `synap_load_skill` may unlock deeper groups on it. Undefined (stdio/dev,
   * the unauthenticated GET/SSE branch) → every tool, as before.
   */
  toolAccessKeyId?: string,
  /**
   * Which reflexes the `instructions` carry (`entry` for an entry-profile
   * key, read by the HTTP door at `initialize`). Default `full`.
   */
  instructionsProfile: InstructionsProfile = "full",
  /**
   * MCP Apps: which renderer serves a tagged object kind to this caller
   * (`ui-tools.ts`). Gates `_meta.ui` on `tools/list`, the `ui://` entries of
   * `resources/list`, and serves `resources/read`. Defaults to "none", so an
   * unwired server's tools and resources are unchanged.
   */
  uiRenderer: UiRendererLookup = NO_UI_RENDERER,
  /**
   * The authenticating key as the tools/call door judges it (`call-fence.ts`):
   * the attribution hard-reject and the W1 grant fence run on EVERY tool call
   * below, whatever shape the HTTP body had. Undefined only where no key
   * exists (stdio/dev, the unauthenticated GET/SSE branch).
   */
  callPrincipal?: McpCallPrincipal,
  /**
   * This pod's purpose line (`podScopeText(...).line`), read by the HTTP door
   * at `initialize`. It leads the `instructions`. Undefined = the reflexes'
   * own first sentence (an unset purpose reads the same).
   */
  scopeLine?: string,
  /**
   * "N standing rules apply to you" (`standingPointerFor`), read by the HTTP
   * door at `initialize`. Undefined = the agent is sent none.
   */
  pointerLine?: string
) {
  // Who is asking, for the renderer ladder (user → workspace → pod). The
  // workspace is the URL lens — the same one `tools/list` is built for.
  const uiCtx = {
    userId: sessionUserId,
    agentUserId,
    workspaceId: defaultWorkspaceId,
  };

  const server = new Server(
    {
      name: "synap-mcp-server",
      title: mcpServerTitle(),
      version: "1.0.0",
      websiteUrl: SYNAP_WEBSITE_URL,
      icons: SYNAP_MCP_ICONS,
    },
    {
      capabilities: {
        resources: {},
        // `listChanged`: `synap_load_skill` can widen an entry key's tool list.
        tools: { listChanged: true },
        prompts: {},
      },
      // Auto-grounding: the static reflexes + (when the HTTP handler resolved the
      // authed user) a live one-line snapshot of their pod, so the model is
      // grounded without having to call anything first.
      instructions: composeInstructions(
        grounding,
        instructionsProfile,
        scopeLine,
        pointerLine
      ),
    }
  );

  // Register resource handlers
  server.setRequestHandler(ListResourcesRequestSchema, async () => {
    return {
      resources: [
        ...(await resources.list()),
        ...(await listUiResources(uiRenderer, uiCtx)),
      ],
    };
  });

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    // HTTP transport: sessionUserId is injected by http-handler.ts (already auth-checked).
    // Stdio transport in production: requires MCP_USER_ID env var.
    if (
      process.env.NODE_ENV === "production" &&
      !sessionUserId &&
      !process.env.MCP_USER_ID
    ) {
      throw new Error(
        "MCP stdio server requires MCP_USER_ID in production. " +
          "Use the HTTP MCP endpoint (POST /mcp) with Authorization: Bearer <api-key> instead."
      );
    }
    // W1 fence: a `synap://` resource is a read door no grant bounds (entity
    // lists, thread context), so a scoped key may not read one. `ui://`
    // documents are static UI, not pod data.
    const resourceRefusal = resourceReadRefusal(
      request.params.uri,
      callPrincipal
    );
    if (resourceRefusal) {
      throw new McpError(MCP_CALL_REFUSED_CODE, resourceRefusal);
    }
    const userId =
      sessionUserId ?? process.env.MCP_USER_ID ?? "dev-placeholder";
    // HTTP: the key's own scopes. stdio/dev only: MCP_SCOPES env fallback.
    const scopes = apiKeyScopes ??
      process.env.MCP_SCOPES?.split(",") ?? ["mcp.read"];

    // MCP Apps `ui://` documents are answered here, BEFORE the Hub adapter,
    // whose `synap://`-only URI parser would reject them as invalid.
    if (request.params.uri.startsWith("ui://")) {
      if (!scopes.includes("mcp.read")) {
        throw new Error("Insufficient permissions: mcp.read required");
      }
      return await readUiResource(request.params.uri, uiRenderer, uiCtx);
    }

    // Hidden fields (step 5): a `synap://` resource (entity lists, thread
    // context) leaves masked as a tool's answer does.
    return await runMaskedExit(
      () => resources.read(request.params.uri, userId, scopes),
      maskResourceResult
    );
  });

  // Register tool handlers
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const all = await tools.list({
      workspaceId: defaultWorkspaceId,
      agentUserId,
      door: "chat",
    });
    // No key (stdio / dev) lists every tool; an old name or a hidden door is
    // never listed, whatever the key.
    const visible = filterToolsForAccess(
      all,
      toolAccessKeyId
        ? await loadKeyToolAccess(toolAccessKeyId)
        : { profile: null, groups: [] }
    );
    return {
      tools: await withToolUiMeta(visible, uiRenderer, uiCtx),
    };
  });

  // One log line per call: the tool it runs, its time, its outcome, never its
  // arguments (`tool-call-log.ts`).
  server.setRequestHandler(
    CallToolRequestSchema,
    withToolCallLog(
      async (request, extra, line) => {
        // HTTP transport: sessionUserId is injected by http-handler.ts (already auth-checked).
        // Stdio transport in production: requires MCP_USER_ID env var.
        if (
          process.env.NODE_ENV === "production" &&
          !sessionUserId &&
          !process.env.MCP_USER_ID
        ) {
          throw new Error(
            "MCP stdio server requires MCP_USER_ID in production. " +
              "Use the HTTP MCP endpoint (POST /mcp) with Authorization: Bearer <api-key> instead."
          );
        }
        // `synap_call_tool` (call-tool.ts) is unwrapped HERE, once, before
        // anything judges the call: the fence and `execute` below see only the
        // INNER tool, exactly as its direct call. The dispatcher has no
        // authority of its own, so its name is never what is judged.
        const toolDefs = await tools.list();
        let name = request.params.name;
        let callArgs: Record<string, unknown> = request.params.arguments ?? {};
        let dispatchedDef: Pick<Tool, "name" | "inputSchema"> | undefined;
        if (name === CALL_TOOL_NAME) {
          const dispatch = await resolveDispatch(
            callArgs,
            toolDefs,
            toolAccessKeyId
              ? visibleToolNames(await loadKeyToolAccess(toolAccessKeyId))
              : null,
            async () => {
              const door = await resolveSkillDoor(agentUserId, toolAccessKeyId);
              return (podName) => doorToolName(podName, door);
            }
          );
          if (dispatch.kind === "answer") return dispatch.result;
          name = dispatch.name;
          callArgs = dispatch.args;
          dispatchedDef = dispatch.def;
          line.tool = name;
          line.via = CALL_TOOL_NAME;
        }

        // The key's refusals (attribution, W1 grant fence), before anything runs,
        // on the tool an old name answers as (resolved here, once: every check
        // reads the definition). The caller's name stays for `execute`, which
        // maps an old argument shape onto the tool's before it runs it.
        // A JSON-RPC error, as the HTTP door's 403 body used to carry.
        if (callPrincipal) {
          const refusal = toolCallRefusal(
            canonicalToolName(name),
            toolDefs,
            callPrincipal
          );
          // Access P3: a missing permission is recorded and files the key's
          // one request; the refusal then names it.
          if (refusal)
            throw new McpError(
              MCP_CALL_REFUSED_CODE,
              await refusalWithRequest({
                refusal,
                toolName: canonicalToolName(name),
                principal: callPrincipal,
                keyId: toolAccessKeyId,
              })
            );
        }
        // The run fence (0510): a replaced run's write answers "replaced, stop".
        const fenced = await runFenceRefusal(canonicalToolName(name), toolDefs);
        if (fenced) return fenced;
        const userId =
          sessionUserId ?? process.env.MCP_USER_ID ?? "dev-placeholder";
        // HTTP: the key's own scopes (deriveMcpScopes). stdio/dev only: env
        // fallback. This is the fix for the door granting every key read+write.
        const scopes = apiKeyScopes ??
          process.env.MCP_SCOPES?.split(",") ?? ["mcp.read", "mcp.write"];

        // A process that RUNS an agent says so on its calls (`X-Synap-Runner`):
        // stamped on the authenticating key only, off the request path.
        if (toolAccessKeyId) {
          const runner = extra.requestInfo?.headers[RUNNER_HEADER];
          void recordWorkerServed(
            toolAccessKeyId,
            typeof runner === "string" ? runner : undefined
          );
        }

        const args = callArgs;
        // Auto-inject the URL's scope (?workspaceId= / ?projectId=) into every tool
        // call when the model didn't pass one. This is how the agent's MCP URL pins
        // its focus: workspace lens + project lens, both orthogonal, both opt-in.
        const scopedArgs = {
          ...(defaultWorkspaceId && !args.workspaceId
            ? { workspaceId: defaultWorkspaceId }
            : {}),
          ...(defaultProjectId && !args.projectId
            ? { projectId: defaultProjectId }
            : {}),
          ...args,
        };

        // What the door does to the caller's arguments is SAID on the reply
        // (`call-notices.ts`): a `limit` the page cap clamped (`limitClamped`).
        // An argument the tool does not take is refused by `tools.execute`.
        const inConnectionSpace = <T>(fn: () => T): T =>
          defaultWorkspaceId && args.workspaceId === undefined
            ? runWithConnectionSpace(defaultWorkspaceId, fn)
            : fn();
        // Hidden fields (step 5): the tool's answer leaves masked for the
        // person it acts for (`access/hidden-fields.ts`); the doors it calls
        // inside answer it whole.
        const { result, notices } = await runMaskedExit(
          () =>
            runWithCallNotices(async () => {
              // Session attribution is resolved SERVER-SIDE in the adapter (derived
              // from the caller's open sessions), so nothing session-shaped is spread
              // into `scopedArgs`. Every write tool declares an OPTIONAL `sessionId`
              // (derived in `tools.list()`, W-C1) — the handle a run that named no
              // conversation keeps itself together with — and an explicit one always
              // wins.
              return inConnectionSpace(() =>
                tools.execute(
                  name,
                  scopedArgs,
                  userId,
                  scopes,
                  sessionUserId,
                  agentUserId,
                  // Service-key confinement — pinned per-request through to the executor.
                  keyType,
                  keyWorkspaceId,
                  toolAccessKeyId
                    ? {
                        keyId: toolAccessKeyId,
                        // Related to THIS request, so a streaming transport carries it
                        // on the call's own response stream. The HTTP door answers
                        // JSON, which drops it: `synap_load_skill` returns the unlocked
                        // tools' schemas, and `synap_call_tool` runs them in the same
                        // turn.
                        notifyToolsChanged: () =>
                          extra.sendNotification({
                            method: "notifications/tools/list_changed",
                          }),
                      }
                    : undefined,
                  // Cancelled request / closed connection — long waits stop on it.
                  extra.signal
                )
              );
            }),
          async (answer) => ({
            ...answer,
            result: await maskToolResult(answer.result),
          })
        );
        const noted = withCallNotices(result, notices);
        return dispatchedDef
          ? withInputSchemaOnError(noted, dispatchedDef)
          : noted;
      },
      { key: toolAccessKeyId }
    )
  );

  // Register prompt handlers
  server.setRequestHandler(ListPromptsRequestSchema, async () => {
    return {
      prompts: await prompts.list(),
    };
  });

  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    return await prompts.get(request.params.name, request.params.arguments);
  });

  return server;
}

/**
 * Start MCP server (for standalone usage)
 */
export async function startMCPServer() {
  const server = createMCPServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Synap MCP Server running on stdio");
}

// If run directly, start the server
if (import.meta.url === `file://${process.argv[1]}`) {
  startMCPServer().catch(console.error);
}
