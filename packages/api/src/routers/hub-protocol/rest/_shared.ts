/**
 * Hub Protocol REST — shared helpers
 *
 * Imported by every per-resource route file under `rest/*.ts`.
 * Mirror the original helpers from hub-protocol-rest.ts so behavior is preserved.
 */

import type { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { createLogger } from "@synap-core/core";
import { resolveAgentDirection } from "@synap-core/types/agents";
import { PG_UUID_RE, uuidParam } from "./_codecs/_openapi.js";
import {
  APP_PUBLIC_ID_PREFIX,
  isAppPublicId,
} from "@synap-core/types/membrane";
import { TRPCError } from "@trpc/server";
import { refusalCodeInCause } from "../../../utils/trpc-cause-code.js";
import {
  assertFreshAuthentication,
  STEP_UP_REFUSAL_BODY,
  STEP_UP_REQUIRED,
} from "../../../utils/device-session.js";
import {
  db,
  users,
  workspaceMembers,
  workspaces,
  proposals,
  eq,
  and,
  isNull,
  or,
  drizzleSql,
  getWorkspaceMembership,
  getDelegatedTurnAgent,
  inArray,
  membershipHolderIds,
} from "@synap/database";
import { agents, apiKeys } from "@synap/database/schema";

// Type only: the value is loaded where it is used. A static import closed a
// circle (its sub-routers reach this file), and the bundle then built the hub
// router before `skills`, which was missing without a word (26 Dec 2026).
import type { hubProtocolRouter } from "../index.js";
import { createHubProtocolCallerContext } from "../utils.js";
import { requireOwnedSessionHandle } from "../_middleware/session.js";
import { userVisibleWhere } from "../../../utils/user-visible-where.js";
import { authoredByUser } from "../../../services/agent-identity-service.js";
import { ownLibraryProposalWhere } from "../../proposals/scope-conditions.js";
import { getUserWorkspaceIds } from "../../../utils/workspace-membership.js";
import { getConfinedWorkspace } from "../confine-workspace.js";
import { isAgentCaller } from "../../../services/library/agent-door.js";
import { canRead, userPrincipal } from "../../../access/door.js";
import type { KeyPrincipal } from "../../../access/key-identity.js";
import {
  CLI_INTEGRATION_HUB_ID,
  isPersonOwnCredential,
} from "../../../access/grant-door-fence.js";

/**
 * Module-scoped pino logger.
 *
 * Type-erased via `: any` to keep the package self-contained — exporting a typed
 * Logger value forces tsc to emit a path back to pino in `.d.ts`, which breaks
 * the `--declaration` portability check (TS2742). Internal callers infer the
 * pino API correctly at use sites.
 */

export const logger: any = createLogger({ module: "hub-protocol-rest" });

/**
 * Variables stored on the Hono request context by the auth middleware.
 *
 * `parentKeyId` and `externalUserId` are populated only when the per-user
 * sub-token feature is enabled (HUB_PROTOCOL_SUB_TOKENS=true) AND the
 * caller forwarded an `X-External-User-Id` header. They let downstream
 * code distinguish "remapped sub-token" from "direct user auth" — most
 * handlers can ignore them.
 */
export type HubVariables = {
  userId: string;
  scopes: string[];
  /**
   * The api_keys.id of the bearer that authenticated this request. Set ONLY
   * when the auth middleware accepted an `Authorization: Bearer` credential —
   * NOT set for `X-Session-Token` callers (Kratos sessions don't have an
   * api_keys row). Routes that need to introspect the bearer (e.g. the
   * `/auth/status` endpoint) must check for `undefined`.
   */
  apiKeyId?: string;
  parentKeyId?: string;
  externalUserId?: string;
  /** Human user the bearer key acts on behalf of (identity link). */
  linkedUserId?: string;
  /**
   * When the request uses an agent API key (key owner has userType='agent' and
   * the key has a linkedUserId), this is set to the key owner's userId so route
   * handlers can attribute proposals to the agent without the caller passing it
   * explicitly in the request body.
   */
  agentUserId?: string;
  /**
   * Who HOLDS the bearer key (`resolveKeyIdentity().principal`): its own id,
   * kind and computer. Set only for an API-key caller; `userId` is the human
   * it acts for.
   */
  keyPrincipal?: KeyPrincipal;
  /**
   * The authenticating key's `keyType` (e.g. "service", "hub_inbound"). Set by
   * the auth middleware for Bearer callers. Used for SERVICE-KEY WORKSPACE
   * CONFINEMENT (Item 3) — a bound `service` key is pinned to its workspace.
   */
  keyType?: string;
  /**
   * The `workspace_id` binding of the authenticating key (null if unbound). For
   * a `service` key this is the confinement boundary applied at the shared door.
   */
  keyWorkspaceId?: string | null;
  /**
   * Set by the auth middleware when the fence admitted this call to
   * `POST /frame/read` only through the room arm (`channel.read`, a grant that
   * does not read the whole floor): the handler then reads a room only.
   */
  frameRoomAdmitted?: boolean;
  /**
   * The authenticating key's `hub_id` (`integration:<kind>` for a key minted by
   * "Connect an integration"), or null. Read by `rejectAgentReviewer`: an
   * integration key other than the CLI never reviews (audit F10).
   */
  keyHubId?: string | null;
  /**
   * The caller's active focus session, resolved ONCE by the session middleware
   * in `hub-protocol-rest.ts` from the client-supplied `X-Session-Id` header.
   *
   * SECURITY: this is only ever set after the middleware has VERIFIED that the
   * session row exists AND belongs to `userId` (the post-remap authenticated
   * principal). An unowned / unknown / malformed header is dropped to
   * `undefined` — never thrown, so a stale header from a closed session cannot
   * break an unrelated write. Route handlers must read THIS, not
   * `c.req.header("x-session-id")`, which is unvalidated client input.
   */
  sessionId?: string;
  /**
   * `person_device` when a Synap app's DEVICE token authenticated the request
   * (the auth middleware's `authenticatePersonDevice`, as `app-session.ts`
   * marks it on /trpc). Unset for a key, a delegation or a Kratos session.
   */
  sessionKind?: "person_device";
  /**
   * The device a DEVICE token belongs to (with `sessionKind`). Partitions the
   * idempotency cache per device, so one device never replays another's
   * answer (`_middleware/idempotency.ts`).
   */
  personDeviceId?: string;
};

/**
 * Typed Hono app — same shape as the root `app` in hub-protocol-rest.ts.
 * Pass this as the `app` argument to every `register*Routes` function so
 * `c.get("scopes")` returns `string[]` rather than `unknown`.
 *
 * This is an `OpenAPIHono` (drop-in superset of `Hono`) so per-resource files
 * can register OpenAPI metadata via `app.openAPIRegistry.registerPath(...)`
 * while keeping vanilla `app.get` / `app.post` handlers for incremental migration.
 */
export type HubHono = OpenAPIHono<{ Variables: HubVariables }>;

/**
 * The Hub REST twin of tRPC's `credentialProcedure`: a route that creates,
 * rotates, widens or approves a CREDENTIAL (a key, a grant, an app's reach, a
 * governance rule, a membership, a share, a webhook…) calls this first and
 * returns what it answers. A Synap app's DEVICE session whose last real
 * sign-in is past the step-up window gets 403 `STEP_UP_REQUIRED` (`reasonCode`
 * as on tRPC): the app re-confirms it is the person and retries. A key, an IS
 * delegation, a Kratos session or a freshly signed-in device passes (null).
 * The ONE predicate is `assertFreshAuthentication` (utils/device-session.ts),
 * over the scope the auth middleware opened for the device. Tripwire:
 * `credential-doors-refuse-device-session` (it finds the Hub routes).
 */
export function refuseStaleDeviceSession(
  c: Context<{ Variables: HubVariables }>
): Response | null {
  try {
    assertFreshAuthentication({ sessionKind: c.get("sessionKind") ?? null });
    return null;
  } catch (err) {
    // Duck-typed (never `instanceof TRPCError`: see `httpStatusForTrpcError`).
    const cause = (err as { cause?: { reasonCode?: unknown } } | null)?.cause;
    if (cause?.reasonCode !== STEP_UP_REQUIRED) throw err;
    return c.json(STEP_UP_REFUSAL_BODY, 403);
  }
}

/**
 * Check whether the current API key holds a scope.
 */
export function hasScope(scopes: string[], required: string): boolean {
  return scopes.includes(required);
}

/**
 * Canonical path-param schema for an id that maps to a Postgres `uuid` column.
 *
 * WHY: `params: z.object({ id: z.string() })` accepts anything, so a truncated
 * or mistyped id (e.g. `c074e8ac`) reached the query builder and Postgres threw
 * `invalid input syntax for type uuid`. Drizzle wraps that in a
 * `DrizzleQueryError` — and the handler's catch-all turned a caller mistake into
 * a 500. A malformed id is a CLIENT error and must be a 400 at the door.
 *
 * Use for every path/query param bound to a `uuid` column. Do NOT use for ids
 * that may legitimately be a slug or an external provider id.
 *
 * Validation failures are shaped by the parent app's `defaultHook`
 * (hub-protocol-rest.ts), which renders `"<field>: <message>"` — so the message
 * below reads as a full sentence after the field name and states both the
 * condition and the recovery action, matching the `key_revoked` envelope.
 *
 * It IS `uuidParam` (`_codecs/_openapi.ts`): the same `PG_UUID_RE` shape as
 * `uuidQueryParam` / `isUuid`, NOT zod's RFC-strict `.uuid()` — that refused
 * ids with version/variant nibbles Postgres stores, so a path and a query/body
 * carrying the SAME stored id validated differently.
 */
export const uuidPathParam = uuidParam;

/**
 * SECURITY — reject a proposal REVIEW action (approve / revert) performed with
 * an AGENT credential. A Hub key linked to an agent user is remapped to its
 * human owner for entity ownership (see hub-protocol-rest.ts — `userId` becomes
 * the owner, `agentUserId` keeps the agent). Approval/revert is the HUMAN review
 * step. Without this an agent key could create-then-self-approve (or self-revert)
 * its own proposals — including destructive deletes — because the remap makes the
 * default `owner_and_admins` gate's `isOwner` check (`sourceId === userId`)
 * trivially pass. Human review must come from a human session, not an agent key.
 *
 * "An agent credential" is the existing definition `isAgentCaller`
 * (`services/library/agent-door.ts`): an agent key OR the Intelligence
 * Service's internal key. The IS key is remapped to its OPERATOR and (on the
 * D4 delegation path, or a "system"-owned legacy key) carries no
 * `agentUserId` — flooring on `agentUserId` alone let the IS approve as the
 * human. Same definition as `rejectAgentApprover` (skills / tools).
 *
 * Returns a 403 `Response` to return from the handler when the caller is an agent
 * credential (and logs the blocked attempt — a meaningful security signal), else
 * `null` to continue. The SINGLE source of truth for this guard across every
 * review door. TODO: a future "trusted reviewer agent" could be an explicit,
 * audited opt-in that bypasses this.
 */
/**
 * A `hub_inbound` key minted by "Connect an integration" for an integration
 * other than the CLI (its `hub_id` is `integration:<kind>`; see
 * `integrationHubId`). The CLI's key is the person's own terminal and keeps
 * reviewing; every other integration kind is a key handed to another app.
 */
export function isNonCliIntegrationKey(
  keyType: string | undefined,
  keyHubId: string | null | undefined
): boolean {
  return (
    keyType === "hub_inbound" &&
    typeof keyHubId === "string" &&
    keyHubId.startsWith("integration:") &&
    keyHubId !== CLI_INTEGRATION_HUB_ID
  );
}

export function rejectAgentReviewer(
  c: Context<{ Variables: HubVariables }>,
  action: "approve" | "revert"
): Response | null {
  const agentUserId = c.get("agentUserId");
  const keyType = c.get("keyType") as string | undefined;
  // AUDIT F10 (2026-10-28): a key minted by "Connect an integration" for
  // anything but the person's own CLI (`custom`, `raycast`, legacy `openclaw`)
  // is a full-access key of the PERSON, so it is no agent credential — and
  // "custom" exists to be pasted into a third-party AI app. Whatever holds it
  // could approve its own or another agent's queued writes. Approval and
  // revert stay a signed-in act: such a key is refused like an agent.
  if (isNonCliIntegrationKey(keyType, c.get("keyHubId"))) {
    logger.warn(
      { keyType, proposalId: c.req.param("id"), action },
      "integration key attempted to review a proposal — blocked (human review required)"
    );
    return c.json(
      {
        error: `An integration key cannot ${action} proposals — ${action} is human review. Open the proposal in Synap, or use the Synap CLI after \`synap login\`.`,
      },
      403
    );
  }
  if (!isAgentCaller({ agentUserId, keyType })) return null;
  logger.warn(
    { agentUserId, keyType, proposalId: c.req.param("id"), action },
    "agent credential attempted to review a proposal — blocked (human review required)"
  );
  const Verb = action[0].toUpperCase() + action.slice(1);
  return c.json(
    {
      error: `An agent credential cannot ${action} proposals — ${action} is human review. ${Verb} from a human session.`,
    },
    403
  );
}

/**
 * SECURITY — reject a non-proposal APPROVAL (turning a skill verb or a tool
 * ON: `/skills/:id/approve`, `/tools/:id/approve`) performed by an agent
 * caller. The sibling of `rejectAgentReviewer`, for the same reason: the
 * agent-key remap makes `userId` the human owner, so the owner-role check
 * behind these doors passes for the agent and it could approve its OWN draft
 * skill. "An agent caller" is the existing definition `isAgentCaller`
 * (`services/library/agent-door.ts`): an agent key OR the Intelligence
 * Service's internal key — no first-party IS flow approves a skill or tool.
 * The canonical procedures refuse an acting agent too (`refuseAgentApprover`);
 * this door answers first, before any read.
 */
export function rejectAgentApprover(
  c: Context<{ Variables: HubVariables }>,
  what: "skill" | "tool"
): Response | null {
  const agentUserId = c.get("agentUserId");
  const keyType = c.get("keyType") as string | undefined;
  if (!isAgentCaller({ agentUserId, keyType })) return null;
  logger.warn(
    { agentUserId, keyType, id: c.req.param("id"), what },
    "agent credential attempted to approve — blocked (human approval required)"
  );
  return c.json(
    {
      error: `An agent credential cannot approve a ${what} — approval is the human step. Approve from a human session.`,
    },
    403
  );
}

export const AGENT_CANNOT_PURGE =
  "Purging needs a human session or a personal access token (--api-key <PAT>)";

/**
 * Is this Hub call the person at their own controls? The fence's one rule
 * (`isPersonOwnCredential`), read off the request the auth door resolved.
 */
export function isPersonsOwnCall(
  c: Context<{ Variables: HubVariables }>
): boolean {
  return isPersonOwnCredential({
    keyType: c.get("keyType") as string | undefined,
    keyHubId: c.get("keyHubId"),
    principalKind: c.get("keyPrincipal")?.kind,
    agentUserId: c.get("agentUserId"),
    externalUserId: c.get("externalUserId"),
  });
}

/**
 * SECURITY — refuse a HARD PURGE (`POST /workspaces/:id/purge`,
 * `POST /projects/:id/purge`) by any caller that is not the person at their
 * own controls (founder S3, 2026-10-20; finding c26c9a96, 2026-12-15). Purge
 * bypasses the proposal flow by design (an explicit, confirm-gated owner
 * action) and reads no grant, while every credential that acts as the person
 * passes the ownership checks behind these doors.
 *
 * The rule is the fence's (`access/grant-door-fence.ts`): the Hub auth door
 * classifies both routes `destructive` and refuses them to every credential
 * `isPersonOwnCredential` does not admit, and to a key without unrestricted
 * access (`destructiveDoorAllowed`). This handler asks the same
 * `isPersonOwnCredential` again, as a second line for a mount that skipped
 * the door: an agent key, the IS (stored key or a turn's delegation), a
 * person's app sign-in (`app_person`), a service, system or external-service
 * key, an integration key other than the person's own CLI. A human session
 * or the person's own personal access token still purges. The tRPC twin
 * (`workspaces.adminDelete`) is session-only (`podAdminProcedure` →
 * `protectedProcedure`, never an API key), and no MCP tool purges.
 */
export function rejectAgentPurger(
  c: Context<{ Variables: HubVariables }>,
  what: "workspace" | "project"
): Response | null {
  const agentUserId = c.get("agentUserId");
  const keyType = c.get("keyType") as string | undefined;
  if (isPersonsOwnCall(c)) return null;
  logger.warn(
    { agentUserId, keyType, what },
    "a credential that is not the person's own attempted a hard purge — blocked"
  );
  return c.json({ error: AGENT_CANNOT_PURGE, code: "AGENT_CANNOT_PURGE" }, 403);
}

/**
 * Is `raw` a syntactically valid uuid?
 *
 * Exported because the 500-on-bad-uuid trap `resolveProposalId` documents below
 * is NOT unique to proposal ids: any query param that reaches a `uuid` column
 * unvalidated makes Postgres throw invalid-uuid-syntax, which the route catch
 * blocks map to 500 — reporting a CLIENT input error as a SERVER fault. Filter
 * params (`sessionId`, `workspaceId`, …) need the same shape check before they
 * are forwarded, so callers get a 400 that names the bad value.
 */
export function isUuid(raw: string): boolean {
  return PG_UUID_RE.test(raw);
}

/**
 * Guard a required PATH param that names a row bound to a Postgres `uuid`
 * column. Returns the id string when valid, or a 400 `Response` to return
 * immediately from the handler.
 *
 * WHY (root cause, not a per-route patch): most Hub REST resource files wire
 * their handler with a plain `app.get/post/patch/delete(path, handler)` and
 * register OpenAPI *documentation* separately via `registerOpenApi()`
 * (`_codecs/_register.ts`) — that registration only feeds `/openapi.json`,
 * it does NOT validate the request (only the ~9 files wired with the real
 * `app.openapi(routeDef, handler)` get schema enforcement for free). So a
 * doc-only `params: zOpenapi.object({ id: uuidParam })` can sit right next
 * to a handler that reads `c.req.param("id")` raw and feeds it straight into
 * a `uuid` column comparison — Postgres throws `invalid input syntax for
 * type uuid` (22P02), the route's catch maps it through
 * `httpStatusForTrpcError`, and a client typo surfaces as a 500. Reproduced
 * live 2026-09-27 on `GET /projects/:id` and `GET /workspaces/:workspaceId`.
 *
 * Call this as the FIRST thing in a handler that reads an id-shaped path
 * param and uses it in a raw query (not one already covered by a route
 * delegating entirely to a tRPC procedure with `z.string().uuid()` input, or
 * one already guarded with `isUuid`/a `Uuid.safeParse` codec — those already
 * 400 before reaching Postgres).
 *
 * Usage: `const id = requireUuidParam(c, "id"); if (id instanceof Response) return id;`
 */
export function requireUuidParam(
  c: Context<{ Variables: HubVariables }>,
  name: string
): string | Response {
  const raw = c.req.param(name) ?? "";
  if (!isUuid(raw)) {
    return c.json(
      { error: `${name} is not a valid id: ${raw}` },
      400
    ) as unknown as Response;
  }
  return raw;
}

/**
 * Guard a required PATH param that names an app by its PUBLIC id,
 * `app_<uuid>` (minted by `AppRepository`; the CLI wire contract and the OAuth
 * `client_id`), never the uuid PK. Same contract as `requireUuidParam`: the id,
 * or a 400 `Response` naming the bad value, so a malformed id is a client
 * error at the door instead of reading as "App not found".
 *
 * Usage: `const id = requireAppPublicIdParam(c, "id"); if (id instanceof Response) return id;`
 */
export function requireAppPublicIdParam(
  c: Context<{ Variables: HubVariables }>,
  name: string
): string | Response {
  const raw = c.req.param(name) ?? "";
  if (!isAppPublicId(raw) || !isUuid(raw.slice(APP_PUBLIC_ID_PREFIX.length))) {
    return c.json(
      { error: `${name} is not a valid app id: ${raw}` },
      400
    ) as unknown as Response;
  }
  return raw;
}

/**
 * Read an OPTIONAL JSON request body — an absent/blank body is `{}`, a
 * MALFORMED one is a 400.
 *
 * WHY: `c.req.json().catch(() => ({}))` folded a parse FAILURE into the empty
 * default, so a truncated `{"restore":true` read as `{}` and the archive door
 * ARCHIVED instead of restoring; a malformed revert/reject body silently lost
 * its `reason`. An empty body and an unreadable one are different facts.
 * Tripwire: `__tripwires__/hub-json-body-malformed-is-400.test.ts`.
 */
export async function readJsonBody(
  c: Context<any, any>
): Promise<{ ok: true; body: unknown } | { ok: false; res: Response }> {
  const text = await c.req.text();
  if (!text.trim()) return { ok: true, body: {} };
  try {
    return { ok: true, body: JSON.parse(text) };
  } catch {
    return {
      ok: false,
      res: c.json({ error: "Invalid JSON body" }, 400),
    };
  }
}
/** A bare hex prefix (git-style short id) — the CLI shows `id.slice(0, 8)`. */
const PROPOSAL_PREFIX_RE = /^[0-9a-f]{4,35}$/i;

/**
 * Resolve a proposal handle into its full UUID.
 *
 * The CLI DISPLAYS and suggests 8-char id prefixes (git-style — `id.slice(0, 8)`
 * on every `proposals list` / approve line), but `proposals.id` is a `uuid`
 * column: feeding a bare prefix into the canonical `WHERE id = $1` lookup makes
 * Postgres throw on invalid-uuid syntax → HTTP 500 on EVERY approve/reject. This
 * turns a prefix into the unique full id it names, scoped to the caller's OWN
 * proposals, so the short ids the CLI prints are valid handles everywhere. A full
 * uuid passes straight through (no query).
 *
 * Throws TRPCError NOT_FOUND (no match / not a plausible id) or BAD_REQUEST
 * (ambiguous prefix) — handlers map both to the right HTTP status.
 */
export async function resolveProposalId(
  userId: string,
  raw: string
): Promise<string> {
  if (PG_UUID_RE.test(raw)) return raw;
  if (!PROPOSAL_PREFIX_RE.test(raw)) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `No proposal matches "${raw}"`,
    });
  }
  // `raw` is validated to [0-9a-f] only — it carries no LIKE wildcards to escape.
  //
  // Scope with the SAME predicate `proposals.list` uses (`userVisibleWhere`) —
  // resolve exactly what we displayed. Scoping by `createdBy` instead would miss
  // the dominant review case: `checkPermissionOrPropose` stamps the human
  // (permission-check.ts:1254), but the agent-initiated paths stamp the AGENT
  // (:771, :1393) — so an AI proposal would list fine, print its short id, then
  // 404 on approve. `userVisibleWhere` also covers pod-wide (NULL workspace)
  // proposals.
  //
  // LENS **or** OWNERSHIP, and the `or` is the whole point. This filter used to
  // be the lens ALONE, described as "disambiguation, not authorization". That
  // was inverted: the authority gate behind it, `computeCanReviewApproval`
  // (routers/proposals/review-authority.ts), treats membership and ownership as
  // ALTERNATIVES — `allowed = canReviewProposal({ memberRole, isOwner })`. So a
  // lens-only pre-filter is a SECOND, STRICTER, UNDECLARED authorization that
  // denies rows the declared gate would allow.
  //
  // Reproduced live on the deployed pod: rejecting proposal
  // `dc46aa36-…` by FULL uuid succeeded (isOwner, no membership — its workspace
  // had been deleted), while the 8-char prefix for the SAME row returned
  // "No proposal matches". Same caller, same door, same proposal.
  //
  // The predicate is not invented here: `services/diagnose/resolve-object-kind.ts`
  // already ships `or(userVisibleWhere(...), authoredByUser(...))` for the same
  // reason. This is consolidation onto that floor, not a new rule.
  //
  // It is NOT an existence oracle: `authoredByUser` has no membership term and
  // all three of its branches anchor to THIS caller, so the resolvable set is
  // exactly (lens list) ∪ (ownership list) — two doors that already hand this
  // caller the same rows with full uuids. Never add a third term without a list
  // door behind it; that WOULD build the oracle.
  const rows = await db
    .select({ id: proposals.id })
    .from(proposals)
    .where(
      and(
        or(
          userVisibleWhere(proposals.workspaceId, userId),
          authoredByUser(userId)
        ),
        // A Library proposal resolves for its person only.
        ownLibraryProposalWhere(userId),
        drizzleSql`${proposals.id}::text LIKE ${`${raw}%`}`
      )
    )
    .limit(2);
  if (rows.length === 0) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `No proposal matches "${raw}"`,
    });
  }
  if (rows.length > 1) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Ambiguous proposal id "${raw}" — provide more characters`,
    });
  }
  return rows[0].id;
}

/**
 * Build a short, DETERMINISTIC prose briefing from a digest's counts —
 * NO LLM call, pure string assembly. Shared by the workspace and project
 * digest endpoints so the two lines read identically.
 *
 * Examples:
 *   "Workspace 'CRM': 42 entities across deal (18), contact (15), company (9).
 *    Most recent: Acme renewal."
 *   "Project 'Q3 Launch': 12 entities across task (5), note (4), spanning
 *    2 workspaces. Most recent: Draft copy."
 */
export function buildDigestSummary(
  subject: string,
  total: number,
  counts: Record<string, number>,
  keyEntities: Array<{ title: string | null }>,
  extra?: string
): string {
  if (total === 0) return `${subject} is empty — no entities yet.`;
  const breakdown = Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([slug, n]) => `${slug} (${n})`)
    .join(", ");
  const mostRecent = keyEntities[0]?.title?.trim() || "untitled";
  return `${subject}: ${total} entities across ${breakdown}${
    extra ? `, ${extra}` : ""
  }. Most recent: ${mostRecent}.`;
}

/**
 * Key types trusted to act on behalf of ANY pod user via a request `userId`.
 * `apiKeyId` alone is NOT that signal — the auth middleware sets it for EVERY
 * bearer key, so gating on it let any agent key name any victim.
 *   - `is_internal`: the CP-JWT-gated Intelligence Service key. Its operator
 *     floor normally arrives via X-Delegated-Operator-Id, but a client built
 *     without that header authenticates as the "system" sentinel and must still
 *     be able to name the operator whose turn it is processing.
 *   - `system`: pod-admin-minted pod-wide service key (api-keys.ts createSystemKey,
 *     a `podAdminProcedure`).
 * `hub_inbound` (agent), `user_pat` and `service` keys are deliberately absent.
 * A `service` key is SELF-MINTABLE: `POST /setup/service` accepts any human-owned
 * `hub-protocol.write` key, and `resolveActingContext` never applies the key's
 * workspace binding to a no-workspace write — so trusting it here let any key
 * holder mint one and name any pod user. The tRPC door (`guard.ts`
 * `assertMayActAs`) already refused it for the same reason.
 */
const OVERRIDE_KEY_TYPES: ReadonlySet<string> = new Set([
  "is_internal",
  "system",
]);

/**
 * Is `requestedUserId` the calling key's OWN agent principal? Under a resolved
 * sub-token the caller is the EXTERNAL end-user; `agentUserId` is still the
 * parent key's agent, an identity that end-user does not hold — so never.
 */
function isOwnAgentPrincipal(
  c: { get: (k: string) => unknown },
  requestedUserId: string
): boolean {
  const agentUserId = c.get("agentUserId") as string | undefined;
  return (
    !!agentUserId && !c.get("externalUserId") && requestedUserId === agentUserId
  );
}

/**
 * The agent the caller's KEY proves, or the one the pod signed for this turn of
 * the AI service; none under an outside end-user.
 */
export function provenAgentOf(c: {
  get: (k: string) => unknown;
}): string | null {
  const agentUserId = c.get("agentUserId") as string | undefined;
  if (c.get("externalUserId")) return null;
  return agentUserId ?? getDelegatedTurnAgent()?.agentUserId ?? null;
}

/**
 * The ONE rule for whether a hub REST caller may NAME `requestedUserId`
 * (a body/query `userId`). A caller may always name an identity it HOLDS:
 *   - no `requestedUserId`, or the authenticated user itself → allowed;
 *   - its own agent principal (`c.get("agentUserId")`) → allowed, and ACTS AS
 *     the authenticated user (`actingUserIdFor`). The CLI `--pod` profile sends
 *     the agent user's id while the linked human is the authenticated user;
 *   - anyone else → only an OVERRIDE_KEY_TYPES bearer. A session caller never
 *     may, and a bearer with no `keyType` fails CLOSED (the column is NOT NULL, so
 *     a missing value means the context was not built by the auth middleware).
 * Use this instead of any inline `!!c.get("apiKeyId")` identity decision. A
 * route that needs the identity to ACT AS calls `actingUserIdFor`, never
 * `requested ?? authUserId` (tripwire: hub-post-identity-contract).
 */
export function mayActAsUser(
  c: { get: (k: string) => unknown },
  requestedUserId: string | null | undefined
): boolean {
  const authUserId = c.get("userId") as string | undefined;
  if (!authUserId) return false;
  if (!requestedUserId || requestedUserId === authUserId) return true;
  if (isOwnAgentPrincipal(c, requestedUserId)) return true;
  if (!c.get("apiKeyId")) return false;
  const keyType = c.get("keyType");
  if (typeof keyType !== "string" || !keyType) return false;
  return OVERRIDE_KEY_TYPES.has(keyType);
}

/**
 * The identity a hub REST request ACTS AS for a body/query `userId`, or `null`
 * when the caller may not name it (answer 403). The same rule as the auth
 * middleware, which makes an agent key act as its LINKED HUMAN
 * (`effectiveUserId = linkedUserId ?? userId`, access/key-identity.ts): a key
 * that names its OWN agent principal acts as the authenticated user (that
 * human), never as the agent. Flooring as the agent read as "not found" (the
 * agent owns no rows) and, forwarded into a hub tRPC procedure, as a 403 from
 * `assertMayActAs` (guard.ts), which only ever accepts the authenticated user.
 * Any other id keeps `mayActAsUser`'s answer: an OVERRIDE_KEY_TYPES bearer may
 * name another user, no one else may.
 */
export function actingUserIdFor(
  c: { get: (k: string) => unknown },
  requestedUserId: string | null | undefined
): string | null {
  if (!mayActAsUser(c, requestedUserId)) return null;
  const authUserId = c.get("userId") as string;
  if (!requestedUserId || isOwnAgentPrincipal(c, requestedUserId))
    return authUserId;
  return requestedUserId;
}

/**
 * Resolve the TRUSTED acting identity + workspace for a hub-protocol REST request.
 *
 * SECURITY — closes a cross-tenant IDOR. The auth middleware already resolves the
 * authoritative acting user into `c.get("userId")`: a Kratos session identity, or
 * an API-key's delegated user (X-External-User-Id mapping / child key). Handlers
 * MUST NOT let a body-supplied `userId` pick a different identity. The rule lives
 * in `actingUserIdFor` (above): a caller may name itself or its own agent
 * principal (which acts as the authenticated user); only an `is_internal` /
 * `system` key may name anyone else; a mismatch is a 403.
 * Then the workspace is bound to that identity: if `body.workspaceId` is given it
 * is membership-checked for the RESOLVED user (no cross-workspace write); if
 * omitted, the write is POD-PERSONAL — `workspaceId` is `null` (an owner-personal
 * resource), with NO first-workspace fallback. The security boundary is preserved:
 * a workspace write still requires membership; a no-workspace write is owner-personal.
 *
 * Returns the bound `{ userId, workspaceId, role }` (where `workspaceId` is `null`
 * for pod-personal writes) or a `{ status, error }` to return directly. Use this
 * instead of reading `body.userId` / `body.workspaceId`.
 */
export async function resolveActingContext(
  c: { get: (k: string) => unknown },
  body: { userId?: string; workspaceId?: string }
): Promise<
  | { ok: true; userId: string; workspaceId: string | null; role: string }
  | { ok: false; status: 400 | 403; error: string }
> {
  const authUserId = c.get("userId") as string | undefined;
  if (!authUserId) return { ok: false, status: 403, error: "Unauthenticated" };

  const userId = actingUserIdFor(c, body.userId);
  if (!userId) {
    return {
      ok: false,
      status: 403,
      error: "userId does not match the authenticated session",
    };
  }

  const workspaceId = body.workspaceId;
  if (!workspaceId) {
    // Founder decision: a write with NO workspace lands pod-personal (an
    // owner-personal resource) instead of being forced into the user's first
    // workspace. NO first-workspace fallback, NO 400.
    return { ok: true, userId, workspaceId: null, role: "owner" };
  }
  // Shape-check BEFORE the DB call: `workspaceId` is bare request input here
  // (route wire schemas commonly validate it as `z.string()`, not
  // `.uuid()`), and `getWorkspaceMembership` binds it straight into a
  // Postgres `uuid` column comparison. An unshaped value (e.g. "__SMOKE__")
  // makes Postgres throw `invalid input syntax for type uuid`, which is a
  // CLIENT error but escapes as a bare 500 to every one of the ~40 REST
  // routes that call this shared resolver. Root-caused here (was previously
  // patched per-route in entities.ts) so every caller gets the fix for free.
  if (!isUuid(workspaceId)) {
    return {
      ok: false,
      status: 400,
      error: `workspaceId is not a valid id: ${workspaceId}`,
    };
  }
  const membership = await getWorkspaceMembership(db, workspaceId, userId);
  if (!membership) {
    return { ok: false, status: 403, error: "Access denied to workspace" };
  }
  return { ok: true, userId, workspaceId, role: membership.role };
}

/**
 * The ONE door for a hub REST route that LOADS an existing row by id and then
 * authorizes the caller against it. `resolveActingContext` is a CREATE door:
 * with no workspace it answers "pod-personal write, you are the owner" without
 * comparing any identity. Fed a loaded row's NULL `workspaceId`, that let any
 * authenticated caller who knew the id read or write ANOTHER user's personal
 * row (a private session, an artifact, a run).
 *
 *   - workspace row → today's membership check, unchanged;
 *   - pod-personal row → its owner must be an identity the caller may act as
 *     (`mayActAsUser`: itself, its own agent principal, or an `is_internal` /
 *     `system` key — the same identities it could already name on any write).
 *     Otherwise the SAME 404 the route returns for a missing row (`notFound`),
 *     so this check is not an existence oracle. A row with no owner fails closed.
 *
 * `row.userId` is the row's OWNER, not its creator: for a run it is the
 * session owner, not `createdBy` (the agent attribution). Tripwire:
 * `__tripwires__/row-acting-context-one-door.test.ts`.
 */
export async function resolveRowActingContext(
  c: { get: (k: string) => unknown },
  row: { workspaceId: string | null; userId: string | null },
  opts: { notFound: string; userId?: string }
): Promise<
  | { ok: true; userId: string; workspaceId: string | null; role: string }
  | { ok: false; status: 400 | 403 | 404; error: string }
> {
  const acting = await resolveActingContext(c, {
    userId: opts.userId,
    ...(row.workspaceId ? { workspaceId: row.workspaceId } : {}),
  });
  if (!acting.ok || row.workspaceId) return acting;
  if (!row.userId || !mayActAsUser(c, row.userId)) {
    return { ok: false, status: 404, error: opts.notFound };
  }
  return acting;
}

/**
 * Map a caught tRPC-door error to the real HTTP status it represents, instead
 * of a blanket 500.
 *
 * DO NOT "clean this up" to `err instanceof TRPCError` — that check LOOKS more
 * correct and IS PROVEN DEAD in the deployed bundle. Commit `9fb3e7d4` shipped
 * exactly that check for the facet REST routes; commit `2a163c7e`, same day,
 * reverted it to duck-typing after live dogfood proof the route still
 * returned 500 — the tsup bundle carries its own `@trpc/server` copy, so the
 * `TRPCError` class thrown at runtime and the one imported for the
 * `instanceof` check are different class identities. This is exactly the kind
 * of gap that survives every gate we have: unit tests run UNBUNDLED (single
 * module graph, `instanceof` passes there), production runs BUNDLED
 * (`instanceof` silently fails there) — tsc cannot see the difference and
 * vitest cannot see the difference, only a live dogfood or a source-grep
 * tripwire can. That gap is how a whole class of "looks fixed in the diff,
 * passes every test" bugs hid for 8+ days (the `getThreadContext`
 * NOT_FOUND→500 incident this helper fixes, plus 13 other call sites across
 * proposals/playbooks/sessions/threads that had the same `instanceof` check
 * and were therefore ALSO silently still 500ing despite reading as handled).
 *
 * UNAUTHORIZED intentionally maps to 403, not the more "correct" 401 — this
 * merges with FORBIDDEN to match the one call site (`entities.ts`
 * `facetErrorStatus`) that is PROVEN correct live. Introducing a new 401
 * split here would be an unreviewed client-visible behavior change (401 can
 * trigger client re-auth/token-refresh paths 403 does not) riding on what is
 * supposed to be a pure bug fix — exactly the kind of surprise this incident
 * is about. If 401 is wanted, it is a separate, deliberate change.
 *
 * Walks the `.cause` chain (depth-limited) because `createCaller` wraps a
 * thrown domain error as `TRPCError{code:'INTERNAL_SERVER_ERROR', cause:
 * <domain error>}` — the meaningful `.code` can sit one or two levels down
 * (mirrors the entities.ts `facetErrorStatus` this helper generalizes).
 */
export function httpStatusForTrpcError(
  err: unknown
): 400 | 403 | 404 | 409 | 412 | 500 {
  // The ONE cause walk + refusal set (`utils/trpc-cause-code.ts`).
  switch (refusalCodeInCause(err)) {
    case "BAD_REQUEST":
      return 400;
    case "FORBIDDEN":
    case "UNAUTHORIZED":
      return 403;
    case "NOT_FOUND":
      return 404;
    // A refusal the caller can act on (a near-twin, a stale base version, a
    // row that moved under a compare-and-set) — never a server fault. Five
    // routes used to patch this locally; the ones that didn't answered 500
    // with the actionable message redacted (dogfood 2026-09-25: an agent's
    // playbook create got an opaque 500 for "extend the existing one").
    case "CONFLICT":
      return 409;
    case "PRECONDITION_FAILED":
      return 412;
    case null:
      return 500;
  }
}

/**
 * Duck-typed `.code` read off a caught error — for call sites that need to
 * branch on a tRPC error code the base `httpStatusForTrpcError` mapping
 * doesn't cover (e.g. CONFLICT→409, NOT_IMPLEMENTED→501). Never use
 * `err instanceof TRPCError` for this — see `httpStatusForTrpcError`'s doc
 * comment for why that check is dead in the bundled build.
 *
 * Walks the `.cause` chain (same depth-4 walk as `httpStatusForTrpcError`),
 * skipping past `INTERNAL_SERVER_ERROR` — that is specifically the sentinel
 * `trpc.ts`'s `errorCatchingMiddleware` uses when it wraps a non-passthrough
 * error as `{code:'INTERNAL_SERVER_ERROR', cause: <original>}` (see
 * `trpc.ts`'s `errorCatchingMiddleware`). A shallow, top-level-only read is
 * correct ONLY when the caller is certain nothing between the throw site and
 * here can wrap it — most call sites here go through `createCaller`, which
 * CAN wrap, so this always walks. Costs nothing when there's no wrapping
 * (returns at depth 0 same as before).
 */
export function errCode(err: unknown): string | undefined {
  let cursor: unknown = err;
  for (
    let depth = 0;
    cursor && typeof cursor === "object" && depth < 4;
    depth++
  ) {
    const code = (cursor as { code?: unknown }).code;
    if (typeof code === "string" && code !== "INTERNAL_SERVER_ERROR") {
      return code;
    }
    cursor = (cursor as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * `getConfinedWorkspace` + its FORBIDDEN catch, collapsed into one call —
 * the single home for the duck-typing rule. Eight REST route files used to
 * hand-roll the identical try/catch around `getConfinedWorkspace`. One call
 * site now:
 *
 *   const confined = confineWorkspaceOrForbidden(c, body.workspaceId);
 *   if (!confined.ok) return c.json({ error: confined.error }, 403);
 *   const clampedWorkspaceId = confined.workspaceId;
 *
 * Re-throws any non-FORBIDDEN error from `getConfinedWorkspace` unchanged
 * (it is documented as pure and FORBIDDEN-only today, but this must not
 * silently swallow a future error class it starts throwing).
 */
export function confineWorkspaceOrForbidden<
  E extends { Variables: { keyType?: string; keyWorkspaceId?: string | null } },
>(
  c: Context<E>,
  requested: string | null | undefined
):
  | { ok: true; workspaceId: string | null | undefined }
  | { ok: false; error: string } {
  try {
    return { ok: true, workspaceId: getConfinedWorkspace(c, requested) };
  } catch (err) {
    if (errCode(err) === "FORBIDDEN") {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Forbidden",
      };
    }
    throw err;
  }
}

/**
 * Resolve the actor ID for a hub protocol write request.
 *
 * If `agentUserId` is provided, verify BOTH:
 *   1. it refers to a real agent user (userType = "agent"), AND
 *   2. the VERIFIED acting `userId` (from `resolveActingContext` / the auth
 *      middleware — never a body-supplied value) is authorized to act as that
 *      agent — i.e. an active `api_keys` row links the agent
 *      (`api_keys.userId = agentUserId`) to this user
 *      (`api_keys.linkedUserId = userId`, the "act-as" grant minted by
 *      `POST /setup/agent`).
 *
 * OR, for (2): the request is an AI-service turn whose POD-SIGNED delegation
 * names this exact agent (`act.sub`) for this exact operator (`sub`) —
 * `getDelegatedTurnAgent()`, entered only by `authenticateIsDelegation` after
 * verifying the pod's own signature. The pod chose that agent for the turn
 * (`resolveIntelligenceService` → the operator's house agent), and a house
 * agent holds no key of its own, so no `api_keys` row can ever link it: without
 * this, every direct write of a turn the pod itself attributed to a house
 * agent was refused here (live 2026-11-09: approved Brand runs, 400 on
 * create_document / update_entity, while capture — which never reads a body
 * agent — went through). The IS cannot widen it: `act.sub` is the pod's
 * signature, not a value the caller picks, and it holds for one operator only.
 *
 * SECURITY: without check (2), any caller could pass an arbitrary
 * `agentUserId` belonging to someone else's agent and have every write
 * attributed to (and governed as) that agent — a governed-agent-write →
 * ungoverned-operator-write IDOR. Reject if the caller cannot act as the
 * named agent.
 */
export async function resolveActorId(
  agentUserId: string | undefined,
  userId: string
): Promise<{ actorId: string } | { error: string }> {
  if (!agentUserId) return { actorId: userId };

  const agent = await db.query.users.findFirst({
    where: and(eq(users.id, agentUserId), eq(users.userType, "agent")),
    columns: { id: true },
  });

  if (!agent) {
    logger.warn(
      { agentUserId, userId },
      "Hub request rejected: invalid agentUserId (not an agent user)"
    );
    return {
      error: "Invalid agentUserId — must be a user with userType='agent'",
    };
  }

  // Acting as your OWN agent identity is always allowed (agentUserId === the
  // verified acting userId — e.g. an agent key calling on its own behalf).
  // The agent the pod signed for this AI-service turn, for this operator, is
  // allowed too (see above).
  const delegated = getDelegatedTurnAgent();
  const podSignedForTurn =
    delegated !== undefined &&
    delegated.agentUserId === agentUserId &&
    delegated.operatorUserId === userId;
  if (agentUserId !== userId && !podSignedForTurn) {
    const grant = await db.query.apiKeys.findFirst({
      where: and(
        eq(apiKeys.userId, agentUserId),
        eq(apiKeys.linkedUserId, userId),
        eq(apiKeys.isActive, true)
      ),
      columns: { id: true },
    });
    if (!grant) {
      logger.warn(
        { agentUserId, userId },
        "Hub request rejected: caller is not authorized to act as this agent"
      );
      return {
        error:
          "Not authorized to act as this agentUserId — no active key links it to the authenticated caller",
      };
    }
  }

  return { actorId: agentUserId };
}

/**
 * May a call made for `userId` name this agent as the one that acted? One that
 * may act as them ({@link resolveActorId}), or one of their own. With
 * `podsOwn`, for the AI service: also one the pod runs for everybody (a
 * persona, the capture agent), never another person's personal AI nor an agent
 * they connected. Null when it may; else why not.
 */
export async function namedAgentRefusal(
  agentUserId: string,
  userId: string,
  opts: { podsOwn: boolean }
): Promise<string | null> {
  const actor = await resolveActorId(agentUserId, userId);
  if (!("error" in actor)) return null;
  const agent = await db.query.users.findFirst({
    where: and(eq(users.id, agentUserId), eq(users.userType, "agent")),
    columns: { createdByUserId: true, createdVia: true, isPersonalAgent: true },
  });
  if (!agent) return actor.error;
  if (agent.createdByUserId === userId) return null;
  if (!opts.podsOwn || agent.isPersonalAgent) return actor.error;
  if (resolveAgentDirection({ origin: agent.createdVia }) === "house")
    return null;
  // An agent older than its provenance column, or reused by the AI service's
  // roster, is the pod's own when that roster lists it (migration 0287's rule).
  const listed = await db.query.agents.findFirst({
    where: and(eq(agents.userId, agentUserId), eq(agents.ownerType, "synap")),
    columns: { id: true },
  });
  return listed ? null : actor.error;
}

/**
 * The agent a write is filed under, for a door whose body may name one: the
 * key's own agent always, else the one named, when it may act for this person
 * ({@link namedAgentRefusal}). The AI service runs the agent it names, so its
 * name comes before its key's. An empty name is none.
 */
export async function writeAgentOf(
  c: { get: (k: string) => unknown },
  named: string | null | undefined,
  userId: string
): Promise<
  { ok: true; agentUserId: string | undefined } | { ok: false; error: string }
> {
  const own = (c.get("agentUserId") as string | undefined) || undefined;
  if (!named || named === own) return { ok: true, agentUserId: own };
  const byService = c.get("keyType") === "is_internal";
  const error = await namedAgentRefusal(named, userId, { podsOwn: byService });
  if (error) return { ok: false, error };
  return { ok: true, agentUserId: byService ? named : (own ?? named) };
}

/**
 * Get all workspace IDs the user can read: explicit memberships plus
 * pod-visible/pod-joinable source workspaces.
 *
 * Thin re-export of `@synap/api`'s `utils/workspace-membership.ts`
 * `getUserWorkspaceIds` (same package, no import-cycle) — the ONE
 * member-∪-pod-visible implementation. Was a third hand-rolled copy of that
 * union; delegating removes the undeclared duplicate.
 */
export async function getUserAccessibleWorkspaceIds(
  userId: string
): Promise<string[]> {
  return getUserWorkspaceIds(userId);
}

/**
 * Get the workspace IDs the user is an explicit MEMBER of (memberships only —
 * NO pod-visible fallback). Used as the "first accessible workspace" lens
 * fallback by the MCP adapter (recall catalog, relations, linking, capture).
 * Kept distinct from {@link getUserAccessibleWorkspaceIds} so those callers
 * preserve their membership-only semantics.
 *
 * NOTE the name: this is the MEMBER-ONLY variant. `@synap/api`'s
 * `utils/workspace-membership.ts` exports a DIFFERENT `getUserWorkspaceIds`
 * (member ∪ pod-visible). Named `getUserMemberWorkspaceIds` here so an import
 * typo can never silently swap the two semantics.
 */
export async function getUserMemberWorkspaceIds(
  userId: string,
  opts: { activeOnly?: boolean } = {}
): Promise<string[]> {
  // `activeOnly` drops archived workspaces: a reader that gathers per-space
  // data must not read them (every read there fails "has been archived").
  const query = db
    .select({ workspaceId: workspaceMembers.workspaceId })
    .from(workspaceMembers);
  const rows = opts.activeOnly
    ? await query
        .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
        .where(
          and(
            inArray(workspaceMembers.userId, membershipHolderIds(userId)),
            isNull(workspaces.archivedAt)
          )
        )
    : await query.where(
        inArray(workspaceMembers.userId, membershipHolderIds(userId))
      );
  return rows.map((r) => r.workspaceId);
}

/**
 * Verify read access for a workspace: the access door's space read
 * (`canRead(p, {workspace})`, `access/door.ts`) for the person alone.
 *
 * Membership (or ownership) always grants read access. Pod-visible/pod-joinable
 * workspaces are also readable by authenticated users on the same data pod, but
 * this does not grant mutation rights.
 */
export async function verifyWorkspaceReadAccess(
  userId: string,
  workspaceId: string
): Promise<boolean> {
  return canRead(userPrincipal(userId), { workspace: workspaceId });
}

/**
 * Typed caller — the return type of createCaller is fully inferred from
 * the hub protocol router definition.
 */
export type HubProtocolCaller = ReturnType<
  typeof hubProtocolRouter.createCaller
>;

/**
 * Helper: get hub protocol caller for current request.
 * Pass workspaceId for workspace-scoped procedures (e.g. entities create/update).
 */
export async function getCaller(
  c: { get: (key: string) => unknown },
  options?: {
    workspaceId?: string | null;
    userId?: string;
    sourceMessageId?: string | null;
    sessionId?: string | null;
  }
): Promise<HubProtocolCaller> {
  // SECURITY KEYSTONE: the acting identity is ALWAYS the authenticated owner
  // resolved by the auth middleware. For the Intelligence Service this is the
  // OPERATOR — its `is_internal` key + `X-Delegated-Operator-Id` header is remapped
  // to the operator's userId in the auth middleware (hub-protocol-rest.ts), so
  // `c.get("userId")` already IS the operator floor here; no per-route delegation
  // is needed. A caller-supplied options.userId is IGNORED — honoring it would let
  // a hub key act as (and read/write the data of) another user. We don't THROW on a
  // mismatch (a redundant/legacy userId in the body shouldn't break first-party
  // tools like the CLI) — we simply never honor it and log the discrepancy.
  //
  // INTENTIONAL ASYMMETRY: the sibling `resolveActingContext` (used by WRITE
  // routes) DOES honor an is_internal/system-key body.userId. Reads here do not — read
  // scoping rides on the auth middleware's identity remap (is_internal→operator,
  // agent-key→linkedUserId), already the correct floor, so a read never needs the
  // route to re-pick the user and allowing it would re-open the cross-user read
  // this revert closed. Writes still need it to attribute the mutation to the
  // specific operator the IS acts for.
  const userId = c.get("userId") as string;
  if (options?.userId && options.userId !== userId) {
    logger.warn(
      { passedUserId: options.userId, resolvedUserId: userId },
      "getCaller: ignoring caller-supplied userId; acting as the resolved owner"
    );
  }
  // A session the route read off the request BODY is held to the header's
  // rule: the caller's own, or the request is refused (its rule must hold).
  const verifiedSession = (c.get("sessionId") as string | undefined) ?? null;
  const sessionId =
    options?.sessionId && options.sessionId !== verifiedSession
      ? await requireOwnedSessionHandle(userId, null, options.sessionId)
      : (options?.sessionId ?? verifiedSession);
  const scopes = c.get("scopes") as string[];
  // SERVICE-KEY CONFINEMENT (Item 3): thread the authenticating key's type +
  // workspace binding so the shared door pins a bound `service` key to its
  // workspace. Undefined for non-Bearer / non-service callers → passthrough.
  const keyType = c.get("keyType") as string | undefined;
  const keyWorkspaceId = c.get("keyWorkspaceId") as string | null | undefined;
  const ctx = await createHubProtocolCallerContext(
    userId,
    scopes,
    options?.workspaceId,
    options?.sourceMessageId,
    // PROVENANCE: fall back to the VERIFIED `X-Session-Id` resolved once by the
    // session middleware. An explicit option still wins (a route that resolved
    // its own session — e.g. from the request body — knows better), but every
    // other route now inherits the caller's focus session instead of dropping
    // it. Never read the raw header here: `c.get("sessionId")` is only set
    // after the ownership check.
    sessionId ?? null,
    // The authenticated agent, so a hub router's write is governed as the key's
    // agent even when the body omits `agentUserId` (`actingAgentUserId`). Not for
    // `is_internal`: the IS names the persona it runs in the body (B1), and its
    // own key owner stays the request's acting agent as the fallback.
    keyType === "is_internal"
      ? undefined
      : ((c.get("agentUserId") as string | undefined) ?? undefined),
    keyType,
    keyWorkspaceId,
    // Only the middleware-verified session: a body-named `sessionId` is
    // provenance, never the session a question may be filed on.
    (c.get("sessionId") as string | undefined) ?? null
  );
  const { hubProtocolRouter } = await import("../index.js");
  return hubProtocolRouter.createCaller(ctx as any);
}
