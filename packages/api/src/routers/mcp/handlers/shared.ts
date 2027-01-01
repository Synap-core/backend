/**
 * MCP tool handlers — shared helpers.
 *
 * Split out of `adapter.ts` (router-decomposition Wave 7): the shared
 * building blocks every domain handler file (`read.ts`, `entity.ts`,
 * `capture.ts`, `capability.ts`, `workspace.ts`, `session.ts`, `build.ts`)
 * imports from — the hub-protocol caller factory, the `ok`/`requireScope`
 * response shapers, focus-session handle resolution, and the capture-door
 * precheck helpers. Content is byte-identical to the original
 * `adapter.ts` lines 86-721 — only `export` was added where a helper
 * crossed a new file boundary, plus the new `McpToolContext` /
 * `McpToolHandler` / `McpHandlerMap` types the dispatch-map refactor needs.
 */

export type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { TRPCError } from "@trpc/server";
import type { ToolArgs, ToolName } from "../define-tool.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { noteLimitClamped } from "../call-notices.js";
// Type only, as in `hub-protocol/rest/_shared.ts`: no static import circle.
import type { hubProtocolRouter } from "../../hub-protocol/index.js";
import { resolveConfinedWorkspace } from "../../hub-protocol/confine-workspace.js";
import {
  getObjectGraph,
  type GraphNeighbor,
  type GraphEnvelope,
} from "../../../services/object-graph/graph-service.js";
import { entityDataNeighbors } from "../../../services/object-graph/entity-data-graph.js";
import type { LinkEndpointType } from "@synap/playbooks";
import { getDb } from "@synap/database";
import { createLogger } from "@synap-core/core";
import { fenceUntrustedData } from "../../../services/agent-dispatch/binding-call.js";
import {
  db,
  entities,
  focusSessions,
  workspaces,
  eq,
  and,
  isNull,
  desc,
  inArray,
  PropertyValueType,
} from "@synap/database";
import {
  logger,
  getUserMemberWorkspaceIds,
  isUuid,
} from "../../hub-protocol/rest/_shared.js";
import { listMemberWorkspaces } from "../../../utils/workspace-membership.js";
import { openLink } from "../../../utils/deep-links.js";
import type { Context } from "../../../types/context.js";

// ── tRPC caller factory ───────────────────────────────────────────────────────

// Named here: inside the function below, `hubProtocolRouter` is the loaded value.
type HubCaller = ReturnType<typeof hubProtocolRouter.createCaller>;

export async function createHubProtocolCaller(
  userId: string,
  scopes: string[],
  agentUserId?: string,
  sessionId?: string | null,
  workspaceId?: string | null,
  // SERVICE-KEY CONFINEMENT: pins a bound `service` key's ambient workspace to
  // its binding via the shared primitive (no-op for other keys). Defence in
  // depth — callers already confine the value they pass, but this guarantees a
  // bound key's ctx lens can never be another workspace.
  keyType?: string | null,
  keyWorkspaceId?: string | null
): Promise<HubCaller> {
  await getDb();

  const confinedWorkspaceId = resolveConfinedWorkspace(
    keyType,
    keyWorkspaceId,
    workspaceId
  );

  // MCP keys use mcp.read / mcp.write scopes. Hub Protocol procedures require
  // hub-protocol.read / hub-protocol.write. Translate at the boundary so callers
  // only need to mint mcp.* keys — no hub-protocol.* knowledge required.
  const hubScopes = Array.from(
    new Set([
      ...scopes,
      ...(scopes.includes("mcp.read") ? ["hub-protocol.read"] : []),
      ...(scopes.includes("mcp.write")
        ? ["hub-protocol.read", "hub-protocol.write"]
        : []),
    ])
  );

  const ctx: Context & {
    scopes?: string[];
    apiKeyId?: string;
    apiKeyName?: string;
  } = {
    db,
    authenticated: true,
    userId,
    // When set (agent-key remap), `userId` is the operator and `agentUserId` is
    // the acting agent — write procs gate on agentUserId so they propose.
    agentUserId: agentUserId ?? null,
    // Link every write in this MCP call to the agent's active focus session so
    // its proposals/entities group under the run. The hub routers propagate
    // ctx.sessionId downward (see hub-protocol/entities.ts createEntity).
    sessionId: sessionId ?? null,
    // AMBIENT governance lens (the MCP URL's `?workspaceId=`). Hub write procs
    // read `ctx.workspaceId` as the caller's ambient workspace; when it is null
    // they fall back to the user's most-recently-updated membership — a random
    // governance lens the acting agent may not work in. NEVER an
    // explicit placement pin: pod-scope kinds must still land pod-wide.
    workspaceId: confinedWorkspaceId ?? null,
    scopes: hubScopes,
    apiKeyId: "mcp",
    apiKeyName: "MCP Server",
    req: undefined,
    user: null,
    session: null,
  };

  const { hubProtocolRouter } = await import("../../hub-protocol/index.js");
  return hubProtocolRouter.createCaller(ctx);
}

// ── Tool result helpers ───────────────────────────────────────────────────────

/**
 * Extract the primary object id from a tool result, in field-priority order:
 *   proposalId → id → entityId → wrapped view.id → documentId → viewId →
 *   channelId → sessionId → nested data.id → wrapped
 *   channel.id / document.id
 * First string hit wins; returns undefined when none is present.
 * `view` is unwrapped before `documentId` so views.create { view, documentId }
 * (canvas) links to the view, not the backing document.
 *
 * `messageId` is intentionally excluded — messages aren't openable, and
 * post_message already resolves via `channelId` (which precedes it here).
 */
/** A surface result's own `openUrl` (`/open/<kind>/<id>?surface=<id>`). */
function surfaceOpenUrl(data: unknown): string | undefined {
  if (!data || typeof data !== "object" || Array.isArray(data))
    return undefined;
  const url = (data as Record<string, unknown>).openUrl;
  return typeof url === "string" && /\/open\/[^/?]+\/[^/?]+\?surface=/.test(url)
    ? url
    : undefined;
}

function primaryObjectId(data: unknown): string | undefined {
  if (!data || typeof data !== "object" || Array.isArray(data))
    return undefined;
  const d = data as Record<string, unknown>;
  const keys = [
    "proposalId",
    "id",
    "entityId",
    "viewId",
    "channelId",
    "sessionId",
  ] as const;
  for (const key of keys) {
    const v = d[key];
    if (typeof v === "string" && v) return v;
  }
  const createdView = d.view as Record<string, unknown> | undefined;
  if (
    createdView &&
    typeof createdView === "object" &&
    typeof createdView.id === "string" &&
    createdView.id
  ) {
    return createdView.id;
  }
  const documentId = d.documentId;
  if (typeof documentId === "string" && documentId) return documentId;
  // `knowledgeKey.id` (the capture global lane's runbook row) is deliberately
  // NOT a link target: no `/open/<id>` probe or viewer resolves a
  // `knowledge_keys` id (it opened "Nothing here"). That lane reads back via
  // `synap_ask` instead — see its `readBack` hint.
  const nested = d.data as Record<string, unknown> | undefined;
  if (
    nested &&
    typeof nested === "object" &&
    typeof nested.id === "string" &&
    nested.id
  ) {
    return nested.id;
  }
  // Wrapped detail shapes: get_channel → { channel: { id } }, get_document →
  // { document: { id } }. views.create is handled above (before documentId).
  for (const wrapper of ["channel", "document"] as const) {
    const w = d[wrapper] as Record<string, unknown> | undefined;
    if (w && typeof w === "object" && typeof w.id === "string" && w.id) {
      return w.id;
    }
  }
  return undefined;
}

/**
 * AI Teaching Substrate: the one reinforcement line every 'proposed' write
 * result carries — added HERE (the one response shaper every handler already
 * flows through), never per-case, so it can't be forgotten on a new door.
 */
const PROPOSAL_REINFORCEMENT_HINT =
  "Tell the user why you proposed this and give them this link.";

/**
 * The hint a DEDUPED write carries: an identical proposal was already pending, so
 * the door returned it instead of creating a second. Tells the agent to stop
 * re-proposing and point the user at the existing review instead.
 */
const PROPOSAL_DUPLICATE_HINT =
  "An identical proposal is already pending review — this did NOT create a new one. Do not re-propose; give the user this link to the existing proposal.";

/**
 * The hint for the OWN-TWIN case (D3, #491): what was sent differs from the
 * returned proposal, but every new entity already waits in it, in the
 * caller's own queue. "Identical" would be false there.
 */
function ownTwinDuplicateHint(link: unknown): string {
  const where = typeof link === "string" && link ? `${link} ` : "";
  return `Your pending proposal ${where}already holds this; it was returned instead of filing a second one.`;
}

/**
 * Text a person other than the caller, or the outside world, wrote: a
 * teammate's document, an external channel message, an answer built from
 * pages kept in the Library. A handler marks it with {@link untrusted}; `ok()`
 * — the one serializer every tool result passes — writes it FENCED
 * (`fenceUntrustedData`, the fence the session room, the change feed and the
 * external-agent wake use), so an instruction planted in it reads as data to
 * the agent, never as Synap speaking (audit F5, 2026-10-28). The caller's own
 * text is never marked and stays as written.
 */
export class UntrustedText {
  constructor(
    readonly text: string,
    /** Where it came from, said in the fence header ("a teammate's document"). */
    readonly source: string
  ) {}
}

/** Mark `text` as third-party; a non-string passes through untouched. */
export function untrusted<T>(text: T, source: string): T | UntrustedText {
  return typeof text === "string" && text !== ""
    ? new UntrustedText(text, source)
    : text;
}

/** The JSON replacer that applies the fence — used by `ok()` only. */
function fenceUntrustedReplacer(_key: string, value: unknown): unknown {
  return value instanceof UntrustedText
    ? fenceUntrustedData(value.text, value.source)
    : value;
}

/**
 * The text `ok()` writes for `data`'s own fields (fenced, compact) — what a
 * handler measures when it fits a reply under the cap (`fit-reply.ts`).
 */
export function replyJson(data: unknown): string {
  return JSON.stringify(data, fenceUntrustedReplacer) ?? "";
}

export function ok(data: unknown): CallToolResult {
  // Best-effort: inject the canonical clickable `link` (`${PUBLIC_URL}/open/<id>`)
  // whenever the result carries a primary object id (see primaryObjectId). The
  // public `/open/:id` route bounces a non-web id typeless and the signed-in app
  // resolves its kind via `GET /api/hub/resolve/:id` (skill, session, playbook,
  // automation, channel, project, …). Every
  // handler flows through this one shaper, so no per-handler edits are needed;
  // arrays, id-less objects, and non-openable ids simply get no link.
  // A surface write already carries its one link: the object's
  // page on that surface, `/open/<kind>/<id>?surface=<surfaceId>`
  // (`attachedSurfaceOpenUrl`). It is the link, never a second one.
  const surfaceLink = surfaceOpenUrl(data);
  const id = surfaceLink ? undefined : primaryObjectId(data);
  const link = surfaceLink ?? (id ? openLink(id) : undefined);
  let payload =
    link && data && typeof data === "object" && !Array.isArray(data)
      ? { ...(data as Record<string, unknown>), link }
      : data;
  if (
    payload &&
    typeof payload === "object" &&
    !Array.isArray(payload) &&
    // Two proposed shapes flow through here: governed writes ({status:
    // "proposed"}) and executeCapability outcomes ({kind: "proposed"}).
    ((payload as Record<string, unknown>).status === "proposed" ||
      (payload as Record<string, unknown>).kind === "proposed")
  ) {
    // DUPLICATE surfacing (one place, every governed-write door): when the write
    // was deduped at the DB door (`deduped: true` rode up on the result), rewrite
    // the outcome to `status: "duplicate"` + a stop-re-proposing hint so the agent
    // learns an identical proposal is already pending. Otherwise keep the normal
    // "proposed" reinforcement hint (respecting a hint a handler already set).
    const p = payload as Record<string, unknown>;
    const deduped = p.deduped === true;
    payload = {
      ...p,
      ...(deduped ? { status: "duplicate" } : {}),
      hint: deduped
        ? p.dedupedAs === "own_pending_twin"
          ? ownTwinDuplicateHint(p.link)
          : PROPOSAL_DUPLICATE_HINT
        : "hint" in p
          ? p.hint
          : PROPOSAL_REINFORCEMENT_HINT,
    };
  }
  return {
    // COMPACT, not pretty. This is the single runtime serialization point for
    // every MCP tool result, and the payload is parsed by a model, never read
    // as a formatted document: the pretty-printer's indentation was a measured
    // 33-36% of the BYTES across nine entity types. (Byte savings only — nobody
    // has measured the token effect, and whitespace tokenizes efficiently.)
    // Third-party text is fenced HERE, the one place (see UntrustedText).
    content: [
      {
        type: "text",
        text: JSON.stringify(payload, fenceUntrustedReplacer),
      },
    ],
  };
}

/**
 * The surface to propose on top of what a write just made. No look is made by
 * default (founder, 7 Dec 2026): a kind, a project or a playbook starts with
 * an invitation, and the AI that made it is told which surface to offer. One
 * optional field, `nextSurface` (`hint` says what to do, `tool` is the first
 * tool to call), on the replies of synap_define_kind, synap_create_project and
 * synap_create_playbook.
 */
export interface NextSurface {
  hint: string;
  tool: string;
}

export const NEXT_SURFACE = {
  defineKind: {
    hint: "Offer its look: synap_find_surfaces {kind: 'profile', id} first (one may exist), then synap_promote_cell_to_renderer (profileSlug, slot 'card'); a playbook works it: synap_propose_app_from_playbook. If proposed (no id yet): once applied, or in the same plan.",
    tool: "synap_find_surfaces",
  },
  createProject: {
    hint: "Offer its home: synap_create_surface, anchor {kind: 'project', id}, body whiteboard, slot 'detail'; give the person that link. If proposed (no id yet): once applied, or in the same plan.",
    tool: "synap_create_surface",
  },
  createPlaybook: {
    hint: "Offer the app that runs it: synap_propose_app_from_playbook. If proposed (no id yet): once applied, or in the same plan.",
    tool: "synap_propose_app_from_playbook",
  },
} as const satisfies Record<string, NextSurface>;

/**
 * `data` with `nextSurface` set, for `ok()` to serialize. An error reply or a
 * non-object passes through untouched: nothing was made, so nothing to show.
 */
export function withNextSurface(data: unknown, next: NextSurface): unknown {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  if ("error" in data) return data;
  return { ...(data as Record<string, unknown>), nextSurface: next };
}

/**
 * ADVISORY WORKSPACE FOCUS precedence (docs/decisions/agent-workspace-focus.md,
 * Layer 2) — pulled out as a pure function so the priority rule is unit-testable
 * without a database: explicit-per-call / service-key pin (`confinedWorkspaceId`)
 * ALWAYS wins; the agent's live focus is consulted ONLY when that resolved to
 * nothing. Never a 403 — a stale focus is just another lens candidate the
 * caller's membership check (`adapter.ts`) may still drop.
 */
export function pickAdvisoryWorkspaceId(
  confinedWorkspaceId: string | undefined,
  agentFocusWorkspaceId: string | null | undefined
): string | undefined {
  return confinedWorkspaceId ?? agentFocusWorkspaceId ?? undefined;
}

export interface EntityWorkspaceResolution {
  workspaceId: string | undefined;
  /** True when no entity workspace could be resolved and we fell back to an
   * arbitrary member workspace — the caller MUST disclose this, not just use it. */
  autoPicked: boolean;
  /** Member-workspace count at the moment of the fallback pick (0 when autoPicked is false). */
  memberCount: number;
}

/**
 * The workspace an entity LIVES in, or `undefined` when it has none: a
 * pod-wide entity (NULL workspace), a deleted one, a missing id. Only a lens
 * candidate, never an access decision: the read that uses it applies the
 * caller's own floor.
 */
export async function entityHomeWorkspaceId(
  entityId: string | undefined
): Promise<string | undefined> {
  if (!entityId) return undefined;
  const entityRow = await db.query.entities.findFirst({
    columns: { workspaceId: true },
    where: and(eq(entities.id, entityId), isNull(entities.deletedAt)),
  });
  return entityRow?.workspaceId ?? undefined;
}

/**
 * Resolve the workspace lens for a tool call that names an entity but was
 * given no explicit `workspaceId`: the entity's OWN workspace is the right
 * lens (not an arbitrary member workspace), so a "no results" answer
 * reflects the entity's real home instead of whichever workspace happened to
 * sort first. Falls back to the first ACTIVE member workspace — and says so
 * via `autoPicked`/`memberCount` — only when the entity's workspace can't be
 * resolved (missing entityId, deleted, pod-global/no workspaceId, not visible
 * to this caller, or archived). Used by `synap_match_playbooks`, whose read
 * needs SOME workspace. `synap_get_relations` does not use the fallback: a
 * read with no lens has a user floor there (`listRelationsPodWide`), so it
 * never picks.
 *
 * Never an ARCHIVED space, home or fallback: every workspace-scoped read
 * refuses one ("This workspace has been archived.", `assertWorkspaceUsable`),
 * so picking it turned a call that named no space into an error (finding
 * 63198108).
 */
export async function resolveEntityWorkspaceId(
  userId: string,
  entityId: string | undefined
): Promise<EntityWorkspaceResolution> {
  const home = await entityHomeWorkspaceId(entityId);
  if (home && !(await isWorkspaceArchived(home))) {
    return { workspaceId: home, autoPicked: false, memberCount: 0 };
  }
  const ids = await getUserMemberWorkspaceIds(userId, { activeOnly: true });
  return { workspaceId: ids[0], autoPicked: true, memberCount: ids.length };
}

/** The space is archived (a missing row is not: the read decides access). */
async function isWorkspaceArchived(workspaceId: string): Promise<boolean> {
  const row = await db.query.workspaces.findFirst({
    columns: { archivedAt: true },
    where: eq(workspaces.id, workspaceId),
  });
  return row?.archivedAt != null;
}

export function requireScope(
  scopes: string[],
  scope: string,
  toolName: string
): void {
  if (!scopes.includes(scope)) {
    // Reachable over HTTP only since the door started honouring the key's own
    // scopes (http-handler.ts deriveMcpScopes); it previously received a
    // hardcoded read+write and could never fail. Name the recovery, not just
    // the denial — this surfaces to the model as recoverable text.
    throw new Error(
      `Tool '${toolName}' requires the '${scope}' scope, which your API key does not grant (it has: ${scopes.length ? scopes.join(", ") : "none"}). ` +
        `Mint a key with the '${scope}' scope in Synap settings → Intelligence → API Keys, or use a read-only tool instead.`
    );
  }
}

// ── Tool execution ────────────────────────────────────────────────────────────

/**
 * Build the uniform graph envelope for any object — the shared core behind both
 * `synap_get_graph` and the `neighbors` embedded in detail fetches (get_entity).
 * Folds in the entity-data graph (relations + property + channel) for
 * entity-backed kinds via the shared `entityDataNeighbors`. `cap` truncates the
 * neighbour list for embedding (counts stay full — honest "showing N of M").
 */
export async function buildGraphEnvelope(
  userId: string,
  scopes: string[],
  kind: string,
  id: string,
  cap?: number
): Promise<GraphEnvelope> {
  const extra: GraphNeighbor[] =
    kind === "entity" || kind === "project"
      ? await entityDataNeighbors(userId, scopes, id)
      : [];
  const envelope = await getObjectGraph(
    userId,
    kind as LinkEndpointType,
    id,
    extra
  );
  if (cap && envelope.neighbors.length > cap) {
    return { ...envelope, neighbors: envelope.neighbors.slice(0, cap) };
  }
  return envelope;
}

// ── Focus-session handle resolution (server-side, never a tool schema) ────────

/**
 * READ-ONLY tools that skip focus-session resolution — the INVERSE of the
 * allow-list this used to be.
 *
 * Resolving a handle costs a DB round-trip, so a tool that could never use one
 * (every read door: get/list/ask/orient/diagnose) still must not pay for it.
 * But an ALLOW-list fails CLOSED against itself: it has to be extended by hand
 * for every new governed write door, and it wasn't — `synap_create_workspace`,
 * `synap_create_skill`, `synap_create_automation`, `synap_run_capability`,
 * `synap_post_message`, `synap_create_cell`, `synap_define_role`,
 * `synap_trigger_automation` and others all wrote `sessionId: undefined` even
 * with an open session, so their proposals carried no session provenance.
 *
 * Inverted, the default is "a write belongs to the session that produced it"
 * and a NEW write door is attributed automatically. The failure mode of a miss
 * flips from "silently loses provenance" to "one extra indexed SELECT on a
 * read" — and a read that resolves a handle is harmless: it is only ever passed
 * to the hub caller as a grouping hint.
 *
 * WHICH tools read is DERIVED, never hand-listed: a tool is read-only exactly
 * when its own definition declares `annotations.readOnlyHint: true` — the
 * same flag every MCP client already sees. The hand-kept `READ_ONLY_TOOLS` set
 * + `synap_get_`/`synap_list_` prefix this replaced fell behind twice at once:
 * it omitted `synap_governance` (declared read-only, "never files anything"),
 * so reading governance earned the false "this write was not filed … grouped
 * in a session opened for you" note; and its prefix swept in
 * `synap_get_channel`, which is get-OR-CREATE and declares itself a write.
 * Ownership is still enforced downstream (`resolveWorkSession`), so this is a
 * performance boundary, never an authorization one.
 */
const readOnlyLogger = createLogger({ module: "mcp-read-only-tools" });

/**
 * True when the tool only reads — no write to group under a session. An
 * unknown tool is a write (fails toward provenance). If the definitions
 * cannot be read, every tool is treated as a write and the failure is logged:
 * the cost is an extra SELECT, never a lost attribution.
 */
export async function isReadOnlyTool(toolName: string): Promise<boolean> {
  try {
    const { readOnlyToolNames } = await import("../define-tool.js");
    return readOnlyToolNames().has(toolName);
  } catch (err) {
    readOnlyLogger.error(
      { err, toolName },
      "read-only tool set unavailable — treating the call as a write"
    );
    return false;
  }
}

/**
 * True when the tool's `sessionId` names the session it ACTS ON
 * (`actsOnSession` on its definition), not the caller's own.
 */
async function actsOnSession(toolName: string): Promise<boolean> {
  const { toolDefinition } = await import("../define-tool.js");
  return toolDefinition(toolName)?.actsOnSession === true;
}

// The session-status vocabulary now lives in a leaf module
// (`services/focus-sessions/session-statuses.ts`) so services can import it
// without pulling this file's hub-protocol router in. Re-exported here so every
// existing importer is unchanged — one declaration, two names for it.
import { IN_FLIGHT_SESSION_STATUSES } from "../../../services/focus-sessions/session-statuses.js";
import { ambientWorkWhere } from "../../../services/focus-sessions/session-kind.js";
import {
  resolveWorkSession,
  requestClientKey,
  type WorkSessionResolution,
} from "../../../services/focus-sessions/resolve-work-session.js";
import { resolveRoomSession } from "../../../services/messaging/room-session.js";
import { attachConversationToNamedSession } from "../../../services/focus-sessions/session-client-binding.js";
export {
  OPEN_SESSION_STATUSES,
  SESSION_STATUSES,
} from "../../../services/focus-sessions/session-statuses.js";

/**
 * A user's open WORK sessions (newest first) — the orient briefing's count.
 * Write attribution does NOT read this: it goes through `resolveWorkSession`.
 */
export async function listOpenFocusSessions(
  userId: string,
  limit = 5,
  /**
   * `"empty"` (default) keeps the historical swallow for callers that only want
   * a best-effort list. `"throw"` is for a caller that REPORTS the count: a
   * failed read is not "zero sessions open", and folding one into the other is
   * how a broken lookup renders as a calm, confident, wrong answer.
   */
  options: { onError?: "empty" | "throw" } = {}
): Promise<Array<{ id: string; goal: string | null; startedAt: Date | null }>> {
  try {
    return await db
      .select({
        id: focusSessions.id,
        goal: focusSessions.goal,
        startedAt: focusSessions.startedAt,
      })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.userId, userId),
          // Open, minus `scheduled`. An appointment is work waiting for a
          // FUTURE slot — never where a present write belongs. It is also
          // usually the newest row: `materializeScheduledSession` never sets
          // `startedAt`, so the column default stamps the cron's materialisation
          // time, and ordering by `startedAt desc` would pick it over the
          // person's real current work.
          inArray(focusSessions.status, [...IN_FLIGHT_SESSION_STATUSES]),
          // The session the PERSON is in. This resolver decides which session
          // an agent's write is FILED UNDER. An open automation run or a
          // receipt is newer than the person's work most mornings (the 08:00
          // crons), and filing a write there is the mis-grouping ambient
          // attach exists to avoid — but a session the person opened and THEN
          // attached to a playbook reads `run` too, and is exactly where their
          // writes belong. `ambientWorkWhere` is the one rule for both.
          ambientWorkWhere()
        )
      )
      // SESSION-KIND-LENS-EXEMPT: the ambient-session RESOLVER returns ids for
      // attribution, not a page a consumer renders — it NARROWS above
      // (which session a write is filed under is the whole question) and
      // projects nothing.
      .orderBy(desc(focusSessions.startedAt))
      .limit(limit);
  } catch (err) {
    logger.warn({ err, userId }, "mcp: list open focus sessions failed");
    if (options.onError === "throw") throw err;
    return [];
  }
}

/**
 * How `ctx.sessionId` was arrived at — carried so a GUESS can announce itself.
 *
 * There was a third rung, `"url"` (the MCP URL's `?sessionId=`). It is gone:
 * nothing in the monorepo ever set that query param (server URLs are registered
 * once per client), so it was permanently `undefined` while threading a
 * parameter through four files — and MCP's SEP-2567 points at tool ARGUMENTS,
 * not transport-adjacent state, for exactly this job.
 */
export type SessionAttribution = "explicit" | "derived";

export interface ResolvedSession {
  sessionId: string;
  /**
   * What the write context records (A1): `explicit` places the write into the
   * session's project. Also `explicit` for the ONE open session this client
   * started, which the report still calls `derived` via `client`.
   */
  attribution: SessionAttribution;
  /**
   * Set when the derived session is this client's auto-opened RECEIPT: its
   * project. The adapter hands it to the gate (`runWithDerivedSession`), which
   * files a write of another project under that project's receipt (B4).
   */
  receipt?: { projectId: string | null };
  /** The session of the run this call comes from: derived, never guessed. */
  run?: true;
}

/**
 * The session `synap_get_session` answers about when none is named — the SAME
 * resolver a write is attributed through (`resolveWorkSession`): this client's
 * own session, else the one unclaimed open work session. Undefined when there
 * is no such session or several (never a guess among them).
 */
export async function resolveAmbientSession(
  userId: string,
  agentUserId?: string
): Promise<WorkSessionResolution> {
  return resolveWorkSession({
    userId,
    clientKey: requestClientKey(agentUserId),
    agentUserId: agentUserId ?? null,
  });
}

/**
 * HOW THIS CALL WAS ATTRIBUTED, as data — the structured twin of the adapter's
 * trailing "Note: …" text (which stays, for clients that read it).
 *
 * Carried on every attributed (non-read) tool result, so a caller never has to
 * parse prose to learn its write was grouped by a guess.
 */
export interface SessionAttributionReport {
  /** `none` = no session: none bound, none unambiguous, or the explicit id was dropped. */
  session: "explicit" | "derived" | "none";
  /**
   * WHERE this call's writes were actually filed — each session by id and
   * name, plus a `topicHint` when a write's project is not the project of the
   * session it landed in (B4). Absent when the call wrote nothing.
   */
  filed?: import("../write-session-report.js").WriteSessionReport;
  /**
   * `derived` only: `client` = the session bound to THIS client (one it
   * started, or the one auto-opened for it); `unclaimed` = the single open work
   * session no client has claimed; `run` = the session of the run a worker
   * launched that this call comes from (decision D4 a64f5801).
   */
  via?: "run" | "client" | "unclaimed";
  /**
   * Several sessions could answer, so NONE was guessed — the write is grouped
   * under this client's own (auto-opened) session instead. Either several
   * unclaimed work sessions, or (with `candidates`) several this client started.
   */
  ambiguous: boolean;
  /**
   * Unclaimed open work sessions counted while resolving; with `candidates`,
   * the open sessions this client started. `null` = NOT counted — an explicit
   * handle or a client-bound session answered first, or the read failed (a
   * failed read is not zero).
   */
  openCount: number | null;
  /**
   * The open sessions THIS client started when there were several (newest
   * first, at most `CLIENT_OPEN_SESSIONS_LISTED`) — pass one as `sessionId`.
   */
  candidates?: Array<{ id: string; title: string; startedAt: string | null }>;
  /**
   * The explicit `sessionId` the caller sent and the resolver DROPPED. The call
   * then carries no session at all (no ambient fallback), which the caller must
   * be able to see without reading logs.
   */
  ignoredSession?: {
    sessionId: string;
    reason: "not-owned" | "ownership-check-failed";
  };
  /**
   * `explicit` only: this conversation had no session of its own and named
   * this one, so it is now attached to it: its later unaddressed writes are
   * filed there (`attachConversationToNamedSession`, founder's answer 6).
   */
  attached?: true;
}

export interface SessionResolution {
  session: ResolvedSession | undefined;
  attribution: SessionAttributionReport;
}

/**
 * Resolve the focus-session handle for THIS tool call, through the ONE
 * resolver every AI door shares (`services/focus-sessions/resolve-work-session.ts`):
 * explicit `args.sessionId` › this client's own session › the single unclaimed
 * open work session › none. It used to fall back to the newest open session
 * POD-WIDE, which filed one agent's writes under another agent's (or the
 * person's) session; a client never inherits another client's session now.
 * With no session, the governance gate auto-opens one for this client at the
 * first real write — see the resolver's header.
 *
 * A named session the caller may not name (not theirs, not a room they take
 * part in) or that cannot be read is REFUSED (a thrown FORBIDDEN / INTERNAL),
 * as at the Hub door: never a silent fallback to no session.
 * `undefined` only for a read-only tool: reads are never attributed.
 */
export async function resolveSessionHandle(
  toolName: string,
  args: Record<string, unknown>,
  userId: string,
  agentUserId?: string
): Promise<SessionResolution | undefined> {
  if (await isReadOnlyTool(toolName)) return undefined;
  // Normalize: sessionId flows to a `uuid` DB column, so a non-string arg is
  // dropped here rather than `as`-cast blindly.
  let explicit =
    typeof args.sessionId === "string" && args.sessionId.trim() !== ""
      ? args.sessionId
      : undefined;
  // Named as the caller's OWN session (attach on naming): a `sessionId` the
  // write is filed under, or a coordination post's `fromSessionId`. Never a
  // session the tool acts on, nor a room the caller posts into.
  let namedAsOwn = !!explicit && !(await actsOnSession(toolName));
  // A COORDINATION POST (`intent` / `toSessionId`) is written FROM the
  // caller's session INTO another session's room: the room names the TARGET,
  // so it must never become this call's session — that filed "A wrote to B"
  // as "B wrote in B". Its own session is the explicit `fromSessionId`, else
  // the client's bound one (the rungs below), as `session-post.ts` derives it.
  const coordinationPost =
    toolName === "synap_post_message" &&
    (args.intent !== undefined || args.toSessionId !== undefined);
  if (
    !explicit &&
    coordinationPost &&
    typeof args.fromSessionId === "string" &&
    args.fromSessionId.trim() !== ""
  ) {
    explicit = args.fromSessionId;
    namedAsOwn = true;
  }
  // A post into a session's OWN room names that session: the channel identifies
  // it as surely as a `sessionId` would. Without this, a post to the room the
  // caller was handed by start_session fell to the ambiguous rung whenever
  // another session was open, and was filed under none of them.
  if (
    !explicit &&
    !coordinationPost &&
    toolName === "synap_post_message" &&
    typeof args.channelId === "string" &&
    isUuid(args.channelId)
  ) {
    const room = await resolveRoomSession(args.channelId);
    if (room && room.userId === userId) explicit = room.id;
  }
  const clientKey = requestClientKey(agentUserId);
  const r = await resolveWorkSession({
    userId,
    explicitSessionId: explicit,
    clientKey,
    agentUserId: agentUserId ?? null,
  });
  // A session the call NAMED and the pod cannot honour is REFUSED, as at the
  // Hub door (`sessionMiddleware`): the session's rule (a session whose writes
  // are proposals) rides the session a write names, so dropping it would let
  // the write go through as if none were named. Nothing is written.
  if (r.ignoredSession) {
    throw new TRPCError(
      !isUuid(r.ignoredSession.sessionId)
        ? {
            code: "BAD_REQUEST",
            message:
              "The session named on this call is not a session id. Name your own session, or none. Nothing was written.",
          }
        : r.ignoredSession.reason === "not-owned"
          ? {
              code: "FORBIDDEN",
              message:
                "The session named on this call is not yours, and you do not take part in its room. Name your own session, or none. Nothing was written.",
            }
          : {
              code: "INTERNAL_SERVER_ERROR",
              message:
                "The session named on this call could not be read. Nothing was written; try again.",
            }
    );
  }
  if (r.source === "explicit" && r.sessionId) {
    const attached =
      namedAsOwn &&
      (await attachConversationToNamedSession({
        userId,
        clientKey,
        sessionId: r.sessionId,
      }));
    return {
      session: { sessionId: r.sessionId, attribution: "explicit" },
      attribution: {
        session: "explicit",
        ambiguous: false,
        openCount: null,
        ...(attached ? { attached: true as const } : {}),
      },
    };
  }
  if (
    (r.source === "run" || r.source === "client" || r.source === "unclaimed") &&
    r.sessionId
  ) {
    // A1, founder decision (2026-12-18): the session THIS conversation started
    // (or attached to by naming it) is NAMED, not guessed, when it is its ONLY
    // open one: `resolveWorkSession` answers `client` + not auto-opened only
    // then (several started ⇒ `none`). It may place the write into its
    // project, exactly as passing its `sessionId` would. The auto-opened
    // receipt, a run's session and the person's unclaimed one stay derived.
    // The REPORT below still says how it was found (`derived` via `client`).
    const ownStarted = r.source === "client" && r.autoOpened === false;
    return {
      session: {
        sessionId: r.sessionId,
        attribution: ownStarted ? "explicit" : "derived",
        ...(r.source === "run" ? { run: true as const } : {}),
        ...(r.receiptProjectId !== undefined
          ? { receipt: { projectId: r.receiptProjectId } }
          : {}),
      },
      attribution: {
        session: "derived",
        via: r.source,
        ambiguous: false,
        openCount: r.unclaimedOpenCount,
      },
    };
  }
  if (r.clientSessions) {
    return {
      session: undefined,
      attribution: {
        session: "none",
        ambiguous: true,
        openCount: r.clientSessions.count,
        candidates: r.clientSessions.sessions,
      },
    };
  }
  return {
    session: undefined,
    attribution: {
      session: "none",
      ambiguous: (r.unclaimedOpenCount ?? 0) > 1,
      openCount: r.unclaimedOpenCount,
      ...(r.ignoredSession ? { ignoredSession: r.ignoredSession } : {}),
    },
  };
}

// ── THE ONE CAPTURE DOOR — shared helpers (design doc §2.2 / §2.3) ────────────
//
// `synap_capture` is the AI-facing write door: ONE tool whose PAYLOAD is a
// gradient — `text` (unstructured) → `entities[]` (structured) → `entities[] +
// relations[]` (graph). An agent never has to classify its own input first,
// which is exactly the classification that broke a real agent against the old
// capture / create_entity / remember_fact split.
//
// Nothing below is a new core. The routing dispatches to the EXISTING capture
// structure→execute pipeline or the EXISTING `submitCaptureGraph`; these helpers
// only carry the uniform receipt and the door-level REJECT guard. The guard runs
// BEFORE governance — a rejected call never reaches `checkPermissionOrPropose`,
// so this is not a governance change.

/** The scope every capture receipt echoes back — where the write actually landed. */
export interface CaptureScope {
  workspaceId: string | null;
  projectId: string | null;
  sessionId: string | null;
}

/**
 * The receipt this file constructs — the door-level REJECT outcome (nothing
 * written, nothing even proposed) and its `applied` twin. The graph branch does
 * NOT use this type: it forwards `submitCaptureGraph`'s own receipt verbatim,
 * which carries the proposal fields.
 *
 * Deliberately NOT modelled (no data behind them on this path — never invent
 * receipt fields): §2.3's `items[]`, `properties`, `next[]`.
 */
export interface CaptureWriteReceipt {
  /**
   * `partial` = entities landed but at least one submitted relation did not
   * (named in the response's `relationsFailed[]`) — the same word the graph
   * lane derives through `materializedReceiptState`.
   */
  state: "applied" | "partial" | "rejected";
  effectiveWorkspaceId: string | null;
  projectId?: string;
  /**
   * Per-requested-coordinate PROJECT outcome — intent measured against what
   * ACTUALLY happened, so a dropped pin is never silent (the false-success bug).
   * `linked` = a deterministic rung stamped `belongs_to_project`; `not_linked` =
   * a coordinate the caller requested that did NOT happen (with a `reason`);
   * `proposed` = an AI suggestion awaiting confirmation. Omitted only when no
   * project was requested. A pin to a project this user can't see, or a
   * project NAME matching none of theirs, is not a receipt state: the whole
   * capture is refused (`CaptureProjectNotFoundError`).
   */
  project?: {
    status: "linked" | "not_linked" | "proposed";
    projectId?: string;
    rung?: number | null;
    reason?: string;
  };
  source: string;
}

/**
 * Reject reasons the door emits. §2.3's fourth reason, `recall-loop`
 * (re-ingesting content the pod itself just served), is deliberately NOT built —
 * it needs per-caller read-receipt provenance that does not exist yet; see the
 * capture-door design doc §2.3.
 */
export type CaptureRejectReason =
  | "already-known"
  | "no-durable-content"
  | "structuring-unavailable"
  /** Domain write had no explicit/advisory workspace — refuse silent membership[0]. */
  | "workspace-required";

/**
 * Minimum durable text. Deliberately tiny: the guard exists to stop empty /
 * whitespace / punctuation-only writes (mem0's 97.8%-junk failure mode), NOT to
 * judge whether a short fact is worth keeping — "Ada left" is durable.
 */
export const CAPTURE_MIN_DURABLE_CHARS = 3;

/**
 * How many structured entities still get the advisory cross-kind pre-check.
 * One `resolveIdentity` is 2-3 queries, so a large batch skips it entirely — the
 * core's OWN dedup (inside `submitCaptureGraph`) runs either way; only the
 * advisory link suggestions are dropped.
 */
export const CAPTURE_CROSSKIND_PRECHECK_MAX = 8;

/**
 * The `property_defs.value_type` PG enum, read off the schema SSOT
 * (`PropertyValueType`, packages/database/src/schema/property-defs.ts) rather
 * than re-listed here. `synap_define_kind` validates against it because the hub
 * door types the field as a bare string and casts — an unknown value would only
 * fail at INSERT with an opaque Postgres enum error.
 */
export const PROPERTY_VALUE_TYPES: string[] = Object.values(PropertyValueType);

/**
 * The agent-supplied WHY for a governed write, read off the MCP `args` bag.
 *
 * Every MCP write tool that reaches `checkPermissionOrPropose` — directly, or
 * through a Hub mutation whose input accepts `reasoning` — declares an optional
 * `reasoning` property and forwards it through this ONE reader. Before it, the
 * MCP door was the only agent transport that could not state a reason: the Hub
 * accepted one at 18 call sites, the tool schemas exposed one at 3 of 35, and
 * the gate therefore stored the placeholder `"<action> <type> requires your
 * approval"` — which the review UI correctly suppresses as "No reason was given
 * for this write."
 *
 * Returns `undefined` (never `""`) for a missing or blank value, so a caller can
 * spread it conditionally and leave a payload byte-identical to what it was.
 *
 * CAPPED at {@link REASONING_MAX_CHARS}. This is an agent-authored string on a
 * new wire, and it does not stay in the payload: the gate stores it as the
 * proposal's `notificationDescription`, which every review surface renders as
 * the row's reason line. Nothing downstream truncates it, so an unbounded value
 * is a one-line field holding a 100KB paragraph — the row becomes unreadable and
 * the queue around it with it. Not an injection concern (no proposal surface
 * renders it as HTML); a LENGTH concern, and the cheapest place to fix it is the
 * one door every MCP write reads it through. The receipt goal already slices at
 * 160 in `deriveAgentProposalSessionGoal`; this cap is deliberately far looser
 * because a reason may legitimately be a paragraph — it only rules out a
 * document.
 */
/**
 * PAGING for the list doors (plan 9992207a, c-paging). MCP schemas are
 * advisory, so a page size or offset from the model is clamped here, never
 * trusted: a non-number reads as the default, a page is at least 1 row.
 * The doors fetch `limit + 1` rows to answer "is there another page?", so a
 * max sits one under the underlying read's own cap.
 */
export const ENTITIES_PAGE_MAX = 999; // entities.list caps limit at 1000
export const SESSIONS_PAGE_MAX = 50;

export function pageLimit(raw: unknown, fallback: number, max: number): number {
  const n =
    typeof raw === "number" && Number.isFinite(raw)
      ? Math.trunc(raw)
      : fallback;
  const used = Math.min(Math.max(n, 1), max);
  // A caller's own `limit` that was not honoured is said on the reply
  // (`limitClamped`, call-notices.ts): 50 rows for `limit: 100` otherwise
  // reads as "there are only 50" (ticket 1ef84d45).
  if (typeof raw === "number" && Number.isFinite(raw) && used !== n) {
    noteLimitClamped(raw, used);
  }
  return used;
}

export function pageOffset(raw: unknown): number {
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0
    ? Math.trunc(raw)
    : 0;
}

/**
 * ONE page of an in-memory list, in the paging shape the list doors share:
 * `total`, `offset`, and `nextOffset` ONLY while another page exists. For the
 * doors whose underlying read has no database paging (workspaces, goals,
 * agents, a graph's neighbours); the DB-paged doors fetch `limit + 1` instead.
 */
export function pageSlice<T>(
  items: readonly T[],
  args: Record<string, unknown>,
  fallback: number,
  max: number
): {
  page: T[];
  paging: { total: number; offset: number; nextOffset?: number };
} {
  const limit = pageLimit(args.limit, fallback, max);
  const offset = pageOffset(args.offset);
  const next = offset + limit;
  return {
    page: items.slice(offset, next),
    paging: {
      total: items.length,
      offset,
      ...(next < items.length ? { nextOffset: next } : {}),
    },
  };
}

/** Default and max page for the unbounded list doors. */
export const LIST_PAGE_DEFAULT = 50;
export const LIST_PAGE_MAX = 200;

/**
 * Default pages of the heavier list doors, sized so one default page fits the
 * 16,000-char reply cap at the row size measured on the founder's pod
 * (digest rows: profile ~270 chars, view ~230, automation ~480, playbook
 * ~480, widget ~1,100, capability ~600): a caller that sends no `limit` gets a
 * page that arrives whole, with `nextOffset` (or `nextCursor`) to continue.
 */
export const PROFILES_PAGE_DEFAULT = 40;
export const VIEWS_PAGE_DEFAULT = 50;
export const AUTOMATIONS_PAGE_DEFAULT = 25;
export const PLAYBOOKS_PAGE_DEFAULT = 25;
export const WIDGETS_PAGE_DEFAULT = 15;
export const CAPABILITIES_PAGE_DEFAULT = 20;
/**
 * One playbook's stages, paged (`synap_list_playbooks {playbookId, limit,
 * offset}`): a stage measured ~1,800 chars on the founder's pod (14 stages,
 * 25 KB), so a default page of 6 fits the cap.
 */
export const PLAYBOOK_STAGES_PAGE_DEFAULT = 6;
export const PLAYBOOK_STAGES_PAGE_MAX = 100;

export const REASONING_MAX_CHARS = 2000;

export function readReasoning(
  args: Record<string, unknown>
): string | undefined {
  const raw = args.reasoning;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim().slice(0, REASONING_MAX_CHARS);
  return trimmed ? trimmed : undefined;
}

export function normalizeCaptureText(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

/** Whitespace / punctuation-only, or shorter than a word → nothing to store. */
export function hasDurableText(normalized: string): boolean {
  return (
    normalized.length >= CAPTURE_MIN_DURABLE_CHARS &&
    /[\p{L}\p{N}]/u.test(normalized)
  );
}

/** Does this entity element carry something storable (or name something real)? */
export function hasDurableEntity(e: Record<string, unknown>): boolean {
  if (typeof e.existingEntityId === "string" && e.existingEntityId) return true;
  if (hasDurableText(normalizeCaptureText(e.title))) return true;
  if (hasDurableText(normalizeCaptureText(e.description))) return true;
  if (hasDurableText(normalizeCaptureText(e.content))) return true;
  const props = e.properties;
  if (props && typeof props === "object" && !Array.isArray(props)) {
    if (Object.keys(props as Record<string, unknown>).length > 0) return true;
  }
  return Array.isArray(e.facets) && e.facets.length > 0;
}

/** The uniform rejection envelope — same `scope` + `writeReceipt` as a success. */
export function captureRejected(params: {
  reason: CaptureRejectReason;
  message: string;
  scope: CaptureScope;
  extra?: Record<string, unknown>;
}): CallToolResult {
  const receipt: CaptureWriteReceipt = {
    state: "rejected",
    effectiveWorkspaceId: params.scope.workspaceId,
    ...(params.scope.projectId ? { projectId: params.scope.projectId } : {}),
    source: "agent",
  };
  // `extra` is spread FIRST on purpose: it carries branch-specific passthrough
  // (the structurer's preview, degraded flags) and must never be able to
  // overwrite the canonical `status` / `reason` / `scope` / receipt fields.
  return ok({
    ...(params.extra ?? {}),
    status: "rejected",
    reason: params.reason,
    message: params.message,
    scope: params.scope,
    writeReceipt: receipt,
  });
}

/**
 * Caller's member workspaces (id + name) for write-placement error messages.
 * Cheap: membership ids + one name query. Same shape as set_workspace_focus.
 */
export async function listMemberWorkspacesForAgent(
  userId: string
): Promise<Array<{ id: string; name: string }>> {
  // Delegates to the one implementation, shared with the tRPC membership
  // denial in `trpc.ts` — never a second copy of "list this user's workspaces".
  return listMemberWorkspaces(userId);
}

/**
 * WRITE placement must not silently land on membership[0] (the wrong-placement
 * bug — data filed into whichever workspace happened to sort first). When
 * neither an explicit/confined `workspaceId` nor an advisory agent focus
 * resolved, fail loud with the accessible list so the agent can pass one or
 * call orient / set_workspace_focus. Same philosophy as `synap_link_entities`.
 *
 * Capture uses the uniform `captureRejected` envelope; other write tools use
 * a bare `{ error, availableWorkspaces }` ok-shaped reject.
 */
export async function rejectMissingWriteWorkspace(
  userId: string,
  opts?: { captureScope?: CaptureScope }
): Promise<CallToolResult> {
  const available = await listMemberWorkspacesForAgent(userId);
  const list =
    available.length === 0
      ? "none yet — create or join a workspace first"
      : available.map((w) => `${w.name} (${w.id})`).join("; ");
  const message =
    `No workspace resolved for this write — refusing to pick an arbitrary membership. ` +
    `Pass workspaceId (process home / list lens), call synap_set_workspace_focus(workspace), or call synap_orient() to list domains. ` +
    `Pod-scope kinds (person, company, knowledge, note…) can omit workspaceId on create/capture — server places them pod-wide; ambient is a read lens, not a silent dump. ` +
    `Available workspaces: ${list}.`;

  if (opts?.captureScope) {
    return captureRejected({
      reason: "workspace-required",
      scope: { ...opts.captureScope, workspaceId: null },
      message,
      extra: { availableWorkspaces: available },
    });
  }
  return ok({
    error: message,
    availableWorkspaces: available,
  });
}

// ── MCP tool dispatch types (router-decomposition Wave 7) ─────────────────

/**
 * Everything a handler needs to execute a tool call — the values
 * `executeMCPToolViaHubProtocol`'s setup phase (adapter.ts) used to close
 * over as bare locals inside the giant switch. One object, one shape, so
 * every domain handler file destructures only the fields it actually uses.
 */
export interface McpToolContext<A = any> {
  toolName: string;
  /**
   * The tool's input as the door PARSED it (`parseToolArgs`): typed in a
   * handler map (`McpHandlerMap`), untyped for a shared helper or a test that
   * calls a handler directly.
   */
  args: A;
  userId: string;
  apiKeyScopes: string[];
  agentUserId?: string;
  sessionId?: string;
  keyType?: string | null;
  keyWorkspaceId?: string | null;
  /** Aborted when the MCP request is cancelled or the client disconnects. */
  signal?: AbortSignal;
  /** Hub Protocol caller with NO ambient workspace lens (governance falls back to membership). */
  caller: Awaited<ReturnType<typeof createHubProtocolCaller>>;
  /** Hub Protocol caller with the resolved `?workspaceId=` lens as ambient governance workspace. */
  lensCaller: Awaited<ReturnType<typeof createHubProtocolCaller>>;
  /** Advisory workspace id (explicit/service-key-pin > agent focus), NOT yet access-checked. */
  requestedWorkspaceId?: string;
  /** `requestedWorkspaceId`, but only when `workspaceAccessible` — the actual governance lens. */
  lensWorkspaceId?: string;
  /** Service-key-confined workspace id (see `resolveConfinedWorkspace`). */
  confinedWorkspaceId?: string;
  /** Whether `requestedWorkspaceId` is accessible to the caller. */
  workspaceAccessible: boolean;
}

export type McpToolHandler = (ctx: McpToolContext) => Promise<CallToolResult>;

/**
 * A domain handler file's slice of the tool → handler map: keyed by a DEFINED
 * tool name (any other key does not compile), each handler's `ctx.args` typed
 * as its tool's parsed input (`ToolArgs`, define-tool.ts).
 */
export type McpHandlerMap = {
  [N in ToolName]?: (
    ctx: McpToolContext<ToolArgs<N>>
  ) => Promise<CallToolResult>;
};
