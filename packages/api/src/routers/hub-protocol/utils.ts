/**
 * Hub Protocol Utilities
 *
 * Shared utilities for creating tRPC callers to regular API endpoints
 */

import {
  getActingAgentUserId,
  getDb,
  getDelegatedTurnAgent,
} from "@synap/database";
import { TRPCError } from "@trpc/server";
import { isPodServiceCaller } from "../../access/pod-access.js";
import { agentBelongsTo } from "./agent-belongs-to.js";
import type { Context } from "../../types/context.js";
import { resolveConfinedWorkspace } from "./confine-workspace.js";
import { appSignInPublicId } from "../../services/app-sign-in-policy.js";

/**
 * Create a tRPC caller context for Hub Protocol
 * This allows Hub Protocol to call regular API endpoints programmatically.
 * When calling workspace-scoped procedures (e.g. entities create/update),
 * pass workspaceId so the same event chain and validation apply.
 *
 * SERVICE-KEY CONFINEMENT (Item 3): when the authenticating key is a bound
 * `service` key, `keyType`/`keyWorkspaceId` (from the auth middleware) pin the
 * effective `ctx.workspaceId` to the key's workspace via
 * {@link resolveConfinedWorkspace} — this is the SHARED DOOR that confines every
 * handler routing through it. Non-service (legacy) keys pass through unchanged.
 * Callers that don't thread the two values (most direct callers today) get
 * legacy passthrough; the common `getCaller` wrapper threads them from context.
 */
export async function createHubProtocolCallerContext(
  userId: string,
  scopes: string[],
  workspaceId?: string | null,
  sourceMessageId?: string | null,
  sessionId?: string | null,
  agentUserId?: string | null,
  keyType?: string | null,
  keyWorkspaceId?: string | null,
  /**
   * The session the request VERIFIABLY runs in (the ownership-checked
   * `X-Session-Id`), apart from `sessionId`, which a REST body may name. Left
   * out, `sessionId` is the verified one (the MCP adapter's). See
   * {@link ambientSessionOf}.
   */
  ambientSessionId?: string | null
): Promise<
  Context & {
    scopes?: string[];
    apiKeyId?: string;
    apiKeyName?: string;
    ambientSessionId?: string | null;
    podService?: boolean;
  }
> {
  const db = await getDb();

  // Positive-pin a bound service key to its workspace (no-op for other keys).
  const confinedWorkspaceId = resolveConfinedWorkspace(
    keyType,
    keyWorkspaceId,
    workspaceId
  );

  const ctx: Context & {
    scopes?: string[];
    apiKeyId?: string;
    apiKeyName?: string;
    ambientSessionId?: string | null;
    podService?: boolean;
  } = {
    db,
    authenticated: true,
    userId,
    scopes,
    apiKeyId: "hub-protocol",
    apiKeyName: "Hub Protocol",
    req: undefined,
    user: null,
    session: null,
    workspaceId: confinedWorkspaceId ?? null,
    // Always brand hub-protocol delegated calls as intelligence-sourced.
    source: "intelligence",
    isHubProtocol: true,
    // The agent acting on behalf of this request (agent-key linkedUserId remap).
    // When set, downstream mutations route through the governance membrane
    // (propose instead of auto-apply); undefined for operator-driven calls.
    agentUserId: agentUserId ?? null,
    // Link proposals created during this request to the triggering message.
    sourceMessageId: sourceMessageId ?? null,
    // Link proposals created during this request to the active session.
    sessionId: sessionId ?? null,
    ...(ambientSessionId !== undefined ? { ambientSessionId } : {}),
    // Marked from the key's stored type, as the auth middleware read it (never
    // from a body): the pod's own service key belongs to the pod without a seat.
    ...(isPodServiceCaller({ apiKeyId: "hub-protocol", keyType })
      ? { podService: true }
      : {}),
  };

  return ctx;
}

/** The session this hub call verifiably runs in: the one an ask may be filed on. */
export function ambientSessionOf(ctx: {
  sessionId?: string | null;
  ambientSessionId?: string | null;
}): string | null {
  return (
    ("ambientSessionId" in ctx ? ctx.ambientSessionId : ctx.sessionId) ?? null
  );
}

/**
 * The `source` a hub forwarder stamps on the write it relays to an entity
 * door, from the KEY, never from the body:
 *  - a person's own app sign-in (`app_person`, backend #94: the grant names
 *    an app and no agent acts, `appSignInPublicId`) writes AS THE PERSON:
 *    `"user"`, so the gate runs the person's ladder (RBAC + the key's grant).
 *    A source it states can only narrow that (`"intelligence"`, a connector
 *    tag): none of `HUB_WRITE_SOURCES` names a person or the system;
 *  - every other hub key is AI: `"intelligence"`, whatever it states. A
 *    stated connector source (`"cli"`, `"n8n"`, …) is not an AI source to the
 *    gate, so honouring it would let an unattributed key leave the
 *    anonymous-AI ladder.
 *
 * Two signatures: with no stated source the result is exactly
 * `"user" | "intelligence"`. A single generic signature let TypeScript infer
 * `S` from the call's contextual type and widen it to `string` (TS2322 at the
 * no-argument call sites).
 */
export function hubWriteSource(): "user" | "intelligence";
export function hubWriteSource<S extends string>(
  stated: S | null | undefined
): S | "user" | "intelligence";
export function hubWriteSource<S extends string>(
  stated?: S | null
): S | "user" | "intelligence" {
  if (!appSignInPublicId()) return "intelligence";
  return stated ?? "user";
}

/**
 * The agent a hub write is governed as — the ONE resolution every hub-protocol
 * tRPC router (and the automations create/trigger gate) uses instead of reading
 * `input.agentUserId` (tripwire: `__tripwires__/hub-acting-agent-from-context`).
 *
 * The AUTHENTICATED agent wins: `ctx.agentUserId` is set by api-key-auth for an
 * agent key (direct tRPC mount) and threaded by `getCaller` on the REST door;
 * then the request's acting-agent scope entered by the key-auth doors, so
 * omitting the field never turns an agent write into an ungoverned operator
 * write. Only a key that is NOT itself an agent may attribute a write to a
 * body-supplied agent (the first-party IS naming the persona it runs) — and
 * only to an agent that belongs to the key's human ({@link agentBelongsTo});
 * naming anyone else's agent is refused, never silently dropped.
 */
export async function actingAgentUserId(
  ctx: { agentUserId?: string | null; userId?: string | null },
  requested?: string | null
): Promise<string | undefined> {
  const authenticated = ctx.agentUserId ?? getActingAgentUserId();
  if (authenticated) return authenticated;
  if (!requested) return undefined;
  if (!ctx.userId || !(await agentBelongsTo(ctx.userId, requested))) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `This key cannot act as agent ${requested}: it is not an agent of this key's person.`,
    });
  }
  return requested;
}

/**
 * The agent a Hub REST door governs a write (or previews a hand-off) as: the
 * ONE resolution `POST` / `PATCH /focus-sessions` and `GET /agents/roster`
 * share, so the three cannot drift.
 *
 *   - An agent key's own identity wins (`c.get("agentUserId")`), then the
 *     request's acting-agent scope (`runWithActingAgent`, entered by the key
 *     doors): a body agent never overrides either (`actingAgentUserId`).
 *   - `is_internal` (the IS) is not itself an agent on this door: it names the
 *     persona it runs (`requested`), as `getCaller` reads it. A stored IS key
 *     with a delegated operator still enters its key owner as the acting
 *     agent (auth middleware), and that agent wins: the write is governed as
 *     an agent either way, never as the person's ungoverned write.
 *   - A pod-signed IS turn (D4, `getDelegatedTurnAgent()`) may name ONLY the
 *     agent the pod signed for it, for its operator (`act.sub`, the proof
 *     `resolveActorId` accepts): naming another agent of the same person, one
 *     the ladder may trust more, is refused, never governed as that agent.
 *   - Any named agent must be an agent of `userId` (`agentBelongsTo`).
 *
 * A refusal throws `TRPCError` FORBIDDEN (the doors answer 403).
 */
export async function hubActingAgent(
  c: { get: (k: string) => unknown },
  userId: string,
  requested?: string | null
): Promise<string | undefined> {
  const keyAgentUserId =
    c.get("keyType") === "is_internal"
      ? undefined
      : ((c.get("agentUserId") as string | undefined) ?? undefined);
  if (requested && !keyAgentUserId && !getActingAgentUserId()) {
    const turn = getDelegatedTurnAgent();
    if (
      turn &&
      (turn.agentUserId !== requested || turn.operatorUserId !== userId)
    ) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: `This turn cannot act as agent ${requested}: the pod signed it for another agent.`,
      });
    }
  }
  return actingAgentUserId({ agentUserId: keyAgentUserId, userId }, requested);
}
