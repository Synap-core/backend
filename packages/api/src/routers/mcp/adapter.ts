/**
 * MCP to Hub Protocol Adapter
 *
 * This adapter allows MCP to use the existing Hub Protocol API,
 * ensuring all operations go through the same event sourcing,
 * validation, security, and worker infrastructure.
 *
 * DISPATCH (router-decomposition Wave 7): `executeMCPToolViaHubProtocol`
 * used to be a single ~3,300-line `switch (toolName)`. It is now a thin
 * setup phase (this file) that builds the shared `McpToolContext` and looks
 * the tool up in `TOOL_HANDLERS` — a `Record<toolName, handler>` merged
 * from the per-domain files under `./handlers/`. Every tool name key and
 * every handler's behavior is preserved byte-for-byte; only the wrapping
 * changed. See `handlers/shared.ts` for the caller factory, `ok`/
 * `requireScope`, and focus-session resolution helpers.
 */

import { capReply } from "./reply-cap.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { resolveConfinedWorkspace } from "../hub-protocol/confine-workspace.js";
import {
  getUserMemberWorkspaceIds,
  logger,
} from "../hub-protocol/rest/_shared.js";
import { getAgentFocusWorkspaceId } from "../../services/agent-identity-service.js";
import {
  runWithDerivedSession,
  runWithNamedSession,
  runWithWriteSessionLedger,
} from "@synap/database";
import { toolError } from "./tool-errors.js";
import {
  fileSuperseding,
  leftFailedNote,
  readSupersedes,
} from "../../services/proposals/supersedes-door.js";
import {
  describeWriteSessions,
  firstTopicHint,
  topicHintNote,
} from "./write-session-report.js";
import {
  createHubProtocolCaller,
  isReadOnlyTool,
  pickAdvisoryWorkspaceId,
  resolveSessionHandle,
  type McpHandlerMap,
  type McpToolHandler,
  type SessionAttributionReport,
} from "./handlers/shared.js";
import { readHandlers } from "./handlers/read.js";
import { entityHandlers } from "./handlers/entity.js";
import { captureHandlers } from "./handlers/capture.js";
import { capabilityHandlers } from "./handlers/capability.js";
import { workspaceHandlers } from "./handlers/workspace.js";
import { sessionHandlers } from "./handlers/session.js";
import { sessionEvaluationHandlers } from "./handlers/session-evaluation.js";
import { buildHandlers } from "./handlers/build.js";
import { ruleHandlers } from "./handlers/rule.js";
import { trackHandlers } from "./handlers/track.js";
import { trackParticipantHandlers } from "./handlers/track-participants.js";
import { workerHandlers } from "./handlers/workers.js";
import { installationHandlers } from "./handlers/installations.js";
import { accessHandlers } from "./handlers/access.js";
import { packageUpdateHandlers } from "./handlers/package-updates.js";
import { fileHandlers } from "./handlers/files.js";
import { devApprovalHandlers } from "./handlers/dev-approval.js";
import { documentDeleteHandlers } from "./handlers/document-delete.js";
import { documentReleaseHandlers } from "./handlers/document-release.js";
import { personalityHandlers } from "./handlers/personality.js";
import { askPersonHandlers } from "./handlers/ask-person.js";
import { parseJsonObject, withUiStructuredContent } from "./ui-tools.js";
import { withReviewSet, writeReviewSet } from "./review-set.js";
import { runToolWithWriteReceipt } from "./write-receipt.js";
import { declaredArgNames, DOOR_WRITE_KEY_ARG } from "./define-tool.js";
import {
  takeProposalUpdates,
  type ProposalUpdate,
} from "../../services/proposals/proposal-updates-digest.js";

export { isReadOnlyTool, pickAdvisoryWorkspaceId } from "./handlers/shared.js";

/**
 * THE dispatch map — every tool `tools/index.ts` defines resolves to exactly
 * one handler here, merged from the per-domain files: a defined tool with no
 * handler, or a handler for no defined tool, does not compile. An old name
 * (`aliases` on a definition) reaches here as its tool's (`tools.execute`).
 */
export const TOOL_HANDLERS = {
  ...readHandlers,
  ...entityHandlers,
  ...captureHandlers,
  ...capabilityHandlers,
  ...workspaceHandlers,
  ...sessionHandlers,
  ...sessionEvaluationHandlers,
  ...buildHandlers,
  ...ruleHandlers,
  ...trackHandlers,
  ...trackParticipantHandlers,
  ...workerHandlers,
  ...installationHandlers,
  ...accessHandlers,
  ...packageUpdateHandlers,
  ...fileHandlers,
  ...devApprovalHandlers,
  ...documentDeleteHandlers,
  ...documentReleaseHandlers,
  ...personalityHandlers,
  ...askPersonHandlers,
  // `synap_load_skill` and `synap_call_tool` are answered by the door itself
  // (`tools.execute`, `mcp/index.ts`), never dispatched here.
} satisfies Required<
  Omit<McpHandlerMap, "synap_load_skill" | "synap_call_tool">
>;

/**
 * The handler a tool name dispatches to (undefined: an unknown tool). Its
 * `ctx.args` is the door's parse of THAT tool's input (`parseToolArgs`).
 */
export function mcpToolHandler(toolName: string): McpToolHandler | undefined {
  return (TOOL_HANDLERS as unknown as Record<string, McpToolHandler>)[toolName];
}

/**
 * THE dispatcher every MCP tool call goes through (`tools.execute`, and so
 * `synap_call_tool`'s inner call). A write call runs under the one write
 * wrapper (`write-receipt.ts` → `write-requests.ts`): a twin of a call still
 * running gets `outcome: "in_progress"`, a retry of a call whose reply was
 * never delivered gets that reply marked `writeAck: "duplicate-ignored"`
 * (neither runs the handler again), and a call past its budget answers
 * `outcome: "pending"` with an `operationId`.
 */
export async function executeMCPToolViaHubProtocol(
  toolName: string,
  args: Record<string, unknown>,
  userId: string,
  apiKeyScopes: string[],
  _sessionUserId?: string,
  agentUserId?: string,
  keyType?: string | null,
  keyWorkspaceId?: string | null,
  signal?: AbortSignal
): Promise<CallToolResult> {
  return runToolWithWriteReceipt(
    {
      toolName,
      args,
      userId,
      agentUserId,
      readOnly: await isReadOnlyTool(toolName),
    },
    () =>
      executeToolCall(
        toolName,
        handlerArgs(toolName, args),
        userId,
        apiKeyScopes,
        _sessionUserId,
        agentUserId,
        keyType,
        keyWorkspaceId,
        signal
      )
  );
}

/**
 * The arguments a handler sees: the undeclared write key
 * (`DOOR_WRITE_KEY_ARG`) is the dispatcher's, read above by the write
 * receipt; a tool that declares it keeps it.
 */
function handlerArgs(
  toolName: string,
  args: Record<string, unknown>
): Record<string, unknown> {
  if (!Object.hasOwn(args, DOOR_WRITE_KEY_ARG)) return args;
  if (declaredArgNames(toolName)?.includes(DOOR_WRITE_KEY_ARG)) return args;
  const { [DOOR_WRITE_KEY_ARG]: _key, ...rest } = args;
  return rest;
}

async function executeToolCall(
  toolName: string,
  args: Record<string, unknown>,
  userId: string,
  apiKeyScopes: string[],
  _sessionUserId?: string,
  agentUserId?: string,
  /**
   * SERVICE-KEY CONFINEMENT: the authenticating key's `keyType` + workspace
   * binding. When it is a bound `service` key, EVERY workspace this call would
   * touch (the injected `?workspaceId=` lens and every `args.workspaceId` a
   * write reads) is clamped to the binding via `resolveConfinedWorkspace` — the
   * SAME primitive the Hub REST door uses. Non-service/unbound keys pass through
   * unchanged.
   */
  keyType?: string | null,
  keyWorkspaceId?: string | null,
  /** The MCP request's abort signal (`extra.signal`) — for long-running tools. */
  signal?: AbortSignal
): Promise<CallToolResult> {
  const resolution = await resolveSessionHandle(
    toolName,
    args,
    userId,
    agentUserId
  );
  const session = resolution?.session;
  const sessionId = session?.sessionId;

  const caller = await createHubProtocolCaller(
    userId,
    apiKeyScopes,
    agentUserId,
    sessionId,
    null,
    keyType,
    keyWorkspaceId
  );

  // The MCP server auto-injects the URL lens (`?workspaceId=`) into every tool
  // call that accepts it. Entity writes ignored it entirely, so the hub fell
  // back to the user's most-recently-updated workspace membership. `lensCaller`
  // is the same hub caller with that lens as the AMBIENT governance workspace —
  // used by the entity write tools below. Normalized like `sessionId`: a
  // non-string arg is dropped rather than blindly cast.
  //
  // SECURITY: the URL lens is injected ONLY when the model didn't send one
  // (mcp/index.ts), so `args.workspaceId` here can be a MODEL-supplied id. It
  // becomes `ctx.workspaceId`, which the hub write procs consume as the ambient
  // governance workspace WITHOUT re-validating it (`entities.create` only
  // membership-checks `input.targetWorkspaceId`). Gate it here — the same
  // membership lens the capture-graph branch uses.
  const rawRequestedWorkspaceId =
    typeof args.workspaceId === "string" && args.workspaceId.trim() !== ""
      ? args.workspaceId
      : undefined;
  // SERVICE-KEY CONFINEMENT (the one clamp for the whole call): resolve the
  // requested workspace through the shared primitive BEFORE it becomes any lens
  // or write input. A bound `service` key targeting another workspace throws 403
  // HERE (before the switch → every read/write handler is covered); a bound key
  // with no target is positively pinned to its binding; non-service/unbound keys
  // return the requested value unchanged. Downstream reads `requestedWorkspaceId`
  // (the confined value) everywhere it previously read the raw `args.workspaceId`.
  const confinedWorkspaceId =
    resolveConfinedWorkspace(
      keyType,
      keyWorkspaceId,
      rawRequestedWorkspaceId
    ) ?? undefined;
  // ADVISORY WORKSPACE FOCUS (docs/decisions/agent-workspace-focus.md, Layer 2):
  // only consulted when NEITHER an explicit `args.workspaceId` NOR a bound
  // service-key pin resolved anything above — priority is explicit-per-call >
  // service-key pin > agent's live focus. MCP *write* tools that need a
  // concrete home (capture text, create_project/playbook, a playbook launch) must
  // NOT fall back to membership[0] when this is still null — they reject via
  // `rejectMissingWriteWorkspace` (a launch also falls through to the
  // playbook's own workspaceId, then subject/session, before rejecting).
  // Catalog/read tools like list_playbooks use listAllPage (user floor) — no
  // membership[0]. Never overrides, never 403s: a
  // focus on a workspace the caller has since lost access to is silently
  // dropped by the membership check right below, same as any
  // other lens.
  const requestedWorkspaceId = pickAdvisoryWorkspaceId(
    confinedWorkspaceId,
    agentUserId ? await getAgentFocusWorkspaceId(agentUserId) : undefined
  );
  // A LENS, not an object check (plan-access A-2): a space the caller is a
  // MEMBER of, as `X-Workspace-Id` is for tRPC. Not the door's space read,
  // which also admits a pod reader: the hub write procs take this lens as
  // their governance workspace.
  const workspaceAccessible = requestedWorkspaceId
    ? (await getUserMemberWorkspaceIds(userId)).includes(requestedWorkspaceId)
    : false;
  if (requestedWorkspaceId && !workspaceAccessible) {
    // DROPPED, not rejected — like the session handle, the ambient lens is a
    // governance HINT, and falling back to no lens is exactly the (safe)
    // behaviour that predates it. Failing the whole call would also punish the
    // legitimate owner-without-member-row case. Placement PINS still fail loud:
    // the capture-graph branch below reuses this verdict to return Forbidden.
    logger.warn(
      { userId, workspaceId: requestedWorkspaceId, toolName },
      "mcp: workspace lens is not accessible to the caller — ignoring"
    );
  }
  const lensWorkspaceId = workspaceAccessible
    ? requestedWorkspaceId
    : undefined;
  const lensCaller = lensWorkspaceId
    ? await createHubProtocolCaller(
        userId,
        apiKeyScopes,
        agentUserId,
        sessionId,
        lensWorkspaceId,
        keyType,
        keyWorkspaceId
      )
    : caller;

  const handler = mcpToolHandler(toolName);
  if (!handler) {
    throw new Error(
      `Unknown MCP tool: ${toolName}. Call synap_load_skill("catalog") for skills or synap_list_capabilities({query}) to find capabilities.`
    );
  }
  const invokeHandler = () =>
    handler({
      toolName,
      args,
      userId,
      apiKeyScopes,
      agentUserId,
      sessionId,
      keyType,
      keyWorkspaceId,
      signal,
      caller,
      lensCaller,
      requestedWorkspaceId,
      lensWorkspaceId,
      confinedWorkspaceId,
      workspaceAccessible,
    });
  // A1: a GUESSED session still groups every write this call makes, but must
  // never place one into a project. Recorded on the request write context so the
  // ONE project ladder recognises it at every door below — the ~356 gate call
  // sites forward `ctx.sessionId` with no source. A session the caller NAMED is
  // never entered here, even when it happens to be the newest open one.
  //
  // B4: the gate RECORDS where each write was filed (a receipt is chosen per
  // write, by client + project), so the reply below names what landed. A
  // derived RECEIPT carries its project so the gate can re-key a write of
  // another project to that project's receipt.
  //
  // Plan a640c5bb: a session the caller NAMED is entered too, so the gate files into it
  // at every door, not only the doors that forward `ctx.sessionId` (4bc6b9f4).
  const routed = () =>
    session?.attribution === "derived"
      ? runWithDerivedSession(session.sessionId, invokeHandler, session.receipt)
      : session?.attribution === "explicit"
        ? runWithNamedSession(session.sessionId, invokeHandler)
        : invokeHandler();
  // D3 (plan 8032a127): a write that REPLACES a failed proposal names it
  // (`supersedes`, declared only by a definition that says `supersedes`:
  // any other tool's input check refuses it as an unknown key). The ONE door
  // `fileSuperseding` (also Hub REST's) refuses it before the handler when
  // the name cannot be replaced (the insert door checks it again, and the
  // request kind, against the row it files); otherwise the proposal this
  // call files for it ends it.
  const named = readSupersedes(args.supersedes);
  if (!named.ok) return toolError(named.problem);
  const supersedes = named.id;
  const { ledger, result: pending } = runWithWriteSessionLedger(() =>
    fileSuperseding(supersedes, userId, routed)
  );
  const run = await pending;
  if (run.refused !== null) return toolError(run.refused);
  const handled = run.result;
  // Said when nothing this call filed went to review (a refusal, a write that
  // applied at once): the failed proposal is still there, and the agent must
  // not believe it ended.
  const result =
    run.slot && !run.slot.replacedBy && !handled.isError
      ? withNote(handled, leftFailedNote(run.slot))
      : handled;
  const filed = resolution
    ? await describeWriteSessions(ledger.filings, { userId, agentUserId })
    : undefined;

  // NO GUESS, SAID ONCE. Several unclaimed sessions were open and none is
  // bound to this client, so the write was NOT filed under any of them — the
  // gate groups it under this client's own auto-opened session instead.
  // Disclosed here (once, in the adapter) so the model can pass `sessionId` or
  // call start_session when the write belongs to existing work. Only when the
  // call FILED something: a validate-only or refused call was grouped nowhere,
  // and start_session creates the caller's own session (A4-a).
  const ambiguityNoted =
    resolution?.attribution.ambiguous &&
    toolName !== "synap_start_session" &&
    filed?.status === "ok" &&
    filed.filedIn.length > 0
      ? withSessionDisclosure(result, resolution.attribution)
      : result;
  // A started session never splits; a write about another project says so,
  // once per session and project (the data rides on `attribution` every time).
  const disclosed =
    filed?.status === "ok" && filed.topicHint && firstTopicHint(filed.topicHint)
      ? withNote(ambiguityNoted, topicHintNote(filed.topicHint))
      : ambiguityNoted;
  // A write filed in a run on one record of a goal: the next record, once.
  // `synap_update_session` says it as `goalNext` when a run hands over.
  const [filedIn] = filed?.status === "ok" ? filed.filedIn : [];
  const nextRecord =
    agentUserId &&
    filedIn?.kind === "session" &&
    !handled.isError &&
    !NAMES_NEXT_ITSELF.has(toolName)
      ? await (
          await import("./goal-steps.js")
        ).nextRecordNote(
          { userId, agentUserId, apiKeyScopes, keyType, keyWorkspaceId },
          filedIn.sessionId
        )
      : undefined;
  const guided = nextRecord ? withNote(disclosed, nextRecord) : disclosed;
  // The same fact as data. The Note above stays (clients may read it); this is
  // what a client can branch on — including an explicit `sessionId` that was
  // DROPPED, which the Note never covered. Reads carry no attribution, and
  // neither does a write whose block would only repeat what the caller said
  // (`attributionCarriesNews`).
  const attribution: SessionAttributionReport | undefined = resolution
    ? { ...resolution.attribution, ...(filed ? { filed } : {}) }
    : undefined;
  const attributed =
    attribution &&
    attributionCarriesNews(attribution, resolution?.session?.sessionId)
      ? withSessionAttribution(guided, attribution)
      : guided;
  // An AGENT is told which of its proposals were decided since its last call
  // (approved / rejected / approval_failed + reason, ≤3 per reply) — otherwise
  // it can only learn it by polling get_proposal (ticket 437d7370). A call with
  // a session hears only the proposals filed under THAT session; a call with
  // none (every read) keeps the agent-wide read.
  const digested = agentUserId
    ? withProposalUpdates(
        attributed,
        await takeProposalUpdates(agentUserId, userId, sessionId)
      )
    : attributed;
  // ONE LINK FOR THE PENDING SET: a write that filed a proposal also hands
  // the agent `reviewSetUrl` — this agent's proposals still pending in the
  // same session, this one included (`review-set.ts`). Every proposed write
  // passes here, so no handler builds it.
  const withSet =
    !digested.isError && ledger.proposals.length > 0
      ? withReviewSet(
          digested,
          await writeReviewSet({
            agentUserId,
            filed: ledger.proposals,
            filings: ledger.filings,
          })
        )
      : digested;
  // MCP Apps: a UI-tagged tool also returns its payload as `structuredContent`
  // for the host's iframe. LAST, so it is read back from the final text block
  // — `link`, `attribution` and `proposalUpdates` included — and the two
  // copies never diverge.
  // THE reply cap, applied last on the text the agent reads (and so on what
  // the structured copy is built from): one door for every tool.
  return withUiStructuredContent(toolName, capReply(toolName, withSet));
}

/**
 * Does this write's `attribution` block tell the caller anything it did not
 * already say? An agent that NAMED its session (and it was kept) and whose
 * writes all landed there learns nothing from `{session:"explicit",
 * ambiguous:false, openCount:null, filed:{status:"ok", filedIn:[<that
 * session>]}}`: 16-54 tokens on every write reply (measured over 24 days).
 * That is the ONE case dropped. Every other block is news and kept as before:
 * a session the caller did not name (`derived` / `none`: the block is where
 * its writes went, and the tool texts point at `attribution.filed`), several
 * open and none guessed (`ambiguous`), the named id dropped
 * (`ignoredSession`), the filing unread (`unavailable`), a write about
 * another project (`topicHint`), a per-call run's `handle`, or a write filed
 * in a session other than the named one.
 */
export function attributionCarriesNews(
  attribution: SessionAttributionReport,
  namedSessionId: string | undefined
): boolean {
  if (attribution.session !== "explicit") return true;
  if (attribution.ambiguous || attribution.ignoredSession) return true;
  const filed = attribution.filed;
  if (!filed) return false;
  if (filed.status !== "ok") return true;
  if (filed.topicHint || filed.handle) return true;
  return filed.filedIn.some((f) => f.sessionId !== namedSessionId);
}

/** Said to the agent when its proposals' decisions could not be read. */
export const PROPOSAL_UPDATES_UNAVAILABLE =
  "Could not read what was decided on your proposals this call; they may have been approved or rejected. Check one with synap_get_proposal before relying on it.";

/**
 * Adds `proposalUpdates` to the tool result's JSON payload (the first text
 * block that parses as a JSON object), or appends it as one JSON text block
 * to a plain-text result. Nothing decided ⇒ the result is returned
 * unchanged. A failed read (`null`) is said as `proposalUpdatesUnavailable`:
 * the agent must not read "could not look" as "nothing was decided".
 */
export function withProposalUpdates(
  result: CallToolResult,
  updates: ProposalUpdate[] | null
): CallToolResult {
  if (updates && updates.length === 0) return result;
  const added =
    updates === null
      ? { proposalUpdatesUnavailable: PROPOSAL_UPDATES_UNAVAILABLE }
      : { proposalUpdates: updates };
  const content = Array.isArray(result.content) ? [...result.content] : [];
  const index = content.findIndex(
    (block) => block.type === "text" && parseJsonObject(block.text) !== null
  );
  if (index === -1) {
    content.push({ type: "text" as const, text: JSON.stringify(added) });
    return { ...result, content };
  }
  const block = content[index] as { type: "text"; text: string };
  content[index] = {
    ...block,
    text: JSON.stringify({ ...parseJsonObject(block.text)!, ...added }),
  };
  return { ...result, content };
}

/**
 * Adds `attribution` to the tool result's JSON payload (the first text block
 * that parses as a JSON object — what `ok()` emits). A result with no JSON
 * object payload (a plain-text error) is returned unchanged: there is no
 * structure to add a field to, and wrapping it would change its shape.
 */
function withSessionAttribution(
  result: CallToolResult,
  attribution: SessionAttributionReport
): CallToolResult {
  if (!Array.isArray(result.content)) return result;
  const index = result.content.findIndex(
    (block) => block.type === "text" && parseJsonObject(block.text) !== null
  );
  if (index === -1) return result;
  const block = result.content[index] as { type: "text"; text: string };
  const payload = parseJsonObject(block.text)!;
  const content = [...result.content];
  content[index] = {
    ...block,
    text: JSON.stringify({ ...payload, attribution }),
  };
  return { ...result, content };
}

/** Appends the ambiguity note to a tool result without disturbing its payload. */
function withSessionDisclosure(
  result: CallToolResult,
  attribution: SessionAttributionReport
): CallToolResult {
  // `openCount` = unclaimed work sessions touched in the last 24 hours, counted
  // exactly (`resolveWorkSession`) — it used to stop at 10 and read as exact.
  // With `candidates` it is the sessions THIS conversation started.
  const openCount = attribution.openCount ?? 0;
  const note = attribution.candidates
    ? `Note: this conversation has ${openCount} open sessions, so this write ` +
      `was not filed under any of them — it is grouped in a session opened ` +
      `for you (named in \`attribution.filed\`). Pass the \`sessionId\` of ` +
      `the one it belongs to (listed in \`attribution.candidates\`).`
    : `Note: ${openCount} of your focus sessions were active in the last 24 hours ` +
      `and none is yours, so this write was not filed under any of them — it is ` +
      `grouped in a session opened for you (named in \`attribution.filed\`). If ` +
      `it belongs to one of them, pass that session's id as \`sessionId\`; to ` +
      `name your own unit of work, call synap_start_session.`;
  return withNote(result, note);
}

/** Appends one text Note to a tool result without disturbing its payload. */
/** Doors whose own reply names the goal's next step. */
const NAMES_NEXT_ITSELF: ReadonlySet<string> = new Set([
  "synap_start_session",
  "synap_update_session",
  "synap_complete_session",
]);

function withNote(result: CallToolResult, note: string): CallToolResult {
  return {
    ...result,
    content: [
      ...(Array.isArray(result.content) ? result.content : []),
      { type: "text" as const, text: note },
    ],
  };
}

/**
 * Read MCP resource by calling Hub Protocol API
 */
export async function readMCPResourceViaHubProtocol(
  uri: string,
  userId: string,
  apiKeyScopes: string[]
): Promise<{
  contents: Array<{ uri: string; mimeType: string; text?: string }>;
}> {
  if (!apiKeyScopes.includes("mcp.read")) {
    throw new Error("Insufficient permissions: mcp.read required");
  }

  const caller = await createHubProtocolCaller(userId, apiKeyScopes);

  const match = uri.match(/^synap:\/\/(\w+)(?:\/(.+))?$/);
  if (!match) throw new Error(`Invalid resource URI: ${uri}`);

  const [, resourceType, resourcePath] = match;

  if (resourceType === "entities") {
    const parts = resourcePath?.split("/") || [];
    const entityType = parts[0]?.replace(/s$/, "");
    const entityId = parts[1];

    if (entityId) {
      // Single-entity read through the same door as `synap_get_entity` — the
      // Hub caller has no by-id get (fetching one row and `.find`ing in it
      // reported "not found" for almost every id).
      const { createHubProtocolCallerContext } =
        await import("../hub-protocol/utils.js");
      const { entitiesRouter } = await import("../entities.js");
      const entity = await entitiesRouter
        .createCaller(
          await createHubProtocolCallerContext(userId, apiKeyScopes)
        )
        .get({ id: entityId });
      return {
        contents: [
          { uri, mimeType: "application/json", text: JSON.stringify(entity) },
        ],
      };
    }

    const entities = await caller.entities.getEntities({
      userId,
      profileSlug: entityType || undefined,
      limit: 100,
    });
    return {
      contents: [
        { uri, mimeType: "application/json", text: JSON.stringify(entities) },
      ],
    };
  }

  if (resourceType === "threads") {
    const parts = resourcePath?.split("/") || [];
    const threadId = parts[0];
    if (!threadId)
      throw new Error("Thread ID required: synap://threads/{id}/context");
    const context = await caller.context.getThreadContext({ threadId });
    return {
      contents: [
        { uri, mimeType: "application/json", text: JSON.stringify(context) },
      ],
    };
  }

  throw new Error(`Unknown resource type: ${resourceType}`);
}
