/**
 * Shared external-action dispatcher — ONE implementation, two entry doors:
 *   1. Human-direct (immediate REST — operator IS the approval)
 *   2. Agent-approved (proposals.ts approve branch — proposal already past governance)
 *
 * Extracted here so the immediate hub paths and the proposal-approval path call
 * the SAME connector.sendMessage / connector.triggerAction — no duplicate sends,
 * no implementation drift.
 */

import { randomUUID } from "crypto";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  isNull,
  isNotNull,
  or,
  drizzleSql,
} from "@synap/database";
import {
  db,
  messages,
  MessageRole,
  MessageAuthorType,
  MessageCategory,
  tools,
  computeMessageHash,
  dispatchMessageEvent,
  oweMessageEvent,
  liveLinkWhere,
} from "@synap/database";
import { oweEvent } from "@synap/events";
import {
  channels,
  ChannelType,
  mcpServers,
  secrets,
  CONNECTION_REAUTH_FAILURE_THRESHOLD,
  links,
  entities,
  skills,
} from "@synap/database/schema";
import { ownerPrivateVisibleWhere } from "../utils/user-visible-where.js";
import { canManageMcpServer } from "../utils/workspace-role.js";
import { getMessagingConnector } from "./index.js";
import { resolveBroker } from "./index.js";
import type { SyncConnectorConnection } from "./SyncConnector.js";
import { resolveVaultSecret } from "../utils/vault-resolver.js";
import {
  resolveCapabilityGrant,
  getRequestGrant,
  inArray,
  proposals,
  ProposalStatus,
  UNDECIDED_PROPOSAL_STATUSES,
  endReplacedProposal,
  getOpenSupersedes,
  accountRefusalMessage,
  AccountOfAnotherError,
  getApprovedRequest,
  refusesAccountOf,
  activeGrantOfSecret,
} from "@synap/database";
import { settleSupersededProposals } from "../services/proposals/settle-superseded.js";
import {
  validateExternalUrl,
  safePublicFetch,
  type ValidateExternalUrlOptions,
} from "@synap/shared-utils";
import {
  getSession,
  invalidateSession,
  isSessionAuth,
  parseSessionAuthConfig,
  sessionCacheKey,
  shouldReauth,
} from "./session-auth.js";
import { resolveIntelligenceService } from "../utils/intelligence-routing.js";
import { gateCapabilityExecution } from "../services/capabilities/gate-capability-execution.js";
import { createPendingProposal } from "../utils/permission-check.js";
import { waitsForAccountOwner } from "../services/proposals/waits-for-account-owner.js";
import { grantWriteDenial } from "../utils/grant-write-check.js";
import {
  resolveNotEnabledRefusal,
  type CapabilityEnableOffer,
} from "../services/capabilities/propose-capability-enable.js";
import {
  carriesRedactedSecret,
  redactForStorage,
  redactSecretKeys,
} from "../utils/redact-secrets.js";
import { isConnectionAuthError } from "../services/connection-health/notify-connector-unhealthy.js";
import { CAPABILITY_RUN_PROPOSAL_TYPE } from "../services/proposals/proposal-class.js";
import {
  describeFileBody,
  encodeProviderFileBody,
  ProviderFileBodyError,
  type EncodedFileBody,
  type ProviderFileBody,
} from "./provider-file-body.js";
import { createLogger } from "@synap-core/core";
import { humanizeToken } from "@synap-core/types/vocabulary";
import {
  parseCredentialRef,
  type CredentialRefScheme,
  usesToolCredential,
} from "@synap-core/types/capability-manifest";
import {
  hasConnectedAccount,
  channelMeta,
  channelPersonId,
  loadSendChannel,
  messagingSendGrantVerdict,
  successorChannel,
  planChannelSend,
  reachHoldAtFiling,
  recordChannelSend,
  resolveSendAccount,
  type DraftedBy,
  type SendChannel,
} from "./channel-send.js";
import type { MessagingConnector } from "./MessagingConnector.js";
import {
  heldSend,
  noAccountToSendFrom,
  type HeldSend,
} from "../services/channels/held-sends.js";
import {
  guardLinkedinAction,
  holdOnThrottle,
  LINKEDIN_UNCOUNTED,
  linkedinAccountOf,
  linkedinActionBlock,
  linkedinProviderAction,
} from "../services/channels/linkedin-account-limits.js";
import { trialSessionWriteRefusal } from "@synap/capability-gate";
import type { SendGuidanceStamp } from "../services/playbooks/playbook-guidance.js";

const logger = createLogger({ module: "external-dispatch" });

/**
 * Mirror a dispatched call's auth outcome onto the connection-health store
 * (`secrets.connection_state` keyed by `accountHint` = the Nango connectionId).
 *
 * This is the reactive health signal — a REUSE of the dispatch
 * `errorClass:"auth"` classification, NOT a probe (providers give no proactive
 * expiry signal; you only learn on the next call). A single auth failure can be a
 * concurrent-refresh race, so we flip to `needs_reauth` only at the
 * CONNECTION_REAUTH_FAILURE_THRESHOLD consecutive failures; any success clears the
 * counter. Best-effort and non-blocking — health is eventually-consistent and must
 * never fail (or slow) the actual call. Only touches capability-connection rows.
 */
async function mirrorConnectionAuthOutcome(
  connectionId: string,
  outcome: "ok" | "auth_fail"
): Promise<void> {
  try {
    if (outcome === "ok") {
      // Reset ONLY when there is something to clear — a no-op UPDATE on every
      // successful call would be needless write load. "Something to clear" is a
      // non-zero counter OR a `needs_reauth` state: the latter can be set with
      // authFailCount=0 by a source OTHER than this reactive path (e.g. a Nango
      // refresh-failure webhook / a reconcile that reads Nango's own error state),
      // so guarding on the counter alone would strand it — a successful call must
      // clear needs_reauth no matter who set it.
      await db
        .update(secrets)
        .set({
          authFailCount: 0,
          connectionState: "connected",
          updatedAt: new Date(),
        })
        .where(
          and(
            // `account_hint` is the FULL Nango connectionId, which is unique per
            // end-user — so keying on it already targets THIS user's row without a
            // userId scope (Nango OAuth connections are never pod-wide shared; only
            // vault keys are). Parity with the failure path's `deletedAt` guard.
            eq(secrets.accountHint, connectionId),
            isNotNull(secrets.capabilityId),
            isNull(secrets.deletedAt),
            or(
              gt(secrets.authFailCount, 0),
              eq(secrets.connectionState, "needs_reauth")
            )
          )
        );
      return;
    }
    // auth_fail: increment + flip to needs_reauth AT the threshold, atomically in
    // SQL (read-modify-write in JS would race concurrent calls on the same conn).
    await db
      .update(secrets)
      .set({
        authFailCount: drizzleSql`${secrets.authFailCount} + 1`,
        lastAuthErrorAt: new Date(),
        connectionState: drizzleSql`CASE WHEN ${secrets.authFailCount} + 1 >= ${CONNECTION_REAUTH_FAILURE_THRESHOLD} THEN 'needs_reauth' ELSE ${secrets.connectionState} END`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(secrets.accountHint, connectionId),
          isNotNull(secrets.capabilityId),
          isNull(secrets.deletedAt)
        )
      );
  } catch (err) {
    logger.warn(
      { err, connectionId },
      "connection-health mirror failed (non-fatal)"
    );
  }
}

/**
 * The failure class a dispatch or a proposal-apply carries.
 *
 * Re-exported, never re-declared: the ONE list lives in
 * `@synap-core/types/failures`, which the api, the clients and relay all read,
 * so a class cannot exist on one side and not the other. Kept exported from
 * here because ~8 api modules already import it by this path.
 * `classifyDispatchFailure` below returns only the DISPATCH members; the four
 * apply-only classes reach `errorClass` through `failure-classification.ts`.
 */
export type { FailureErrorClass } from "@synap-core/types/failures";
import type { FailureErrorClass } from "@synap-core/types/failures";
import {
  PROVIDER_SETUP_MESSAGE,
  dispatchFailureDetail,
} from "./dispatch-failure-detail.js";
export { dispatchFailureDetail } from "./dispatch-failure-detail.js";

/**
 * SINGLE CLASSIFIER — map an already-known dispatch failure ({status, message,
 * errorCode}) to a `FailureErrorClass`. The AUTH decision reuses the SAME
 * `isConnectionAuthError` predicate the connection-health cron uses (never a
 * parallel regex), so "should this reconnect?" has ONE source of truth.
 *
 * Precedence is deliberate (isConnectionAuthError also matches the "no connection
 * found" affordance, so no_connection is split out FIRST; transient outranks auth
 * so a 5xx whose body mentions a token is a Retry, not a Reconnect).
 */
export function classifyDispatchFailure(args: {
  status: number;
  message?: string;
  errorCode?: string;
}): FailureErrorClass {
  const { status } = args;
  const message = args.message ?? "";

  // no_connection — the "enabled but never connected" affordance (a 404 whose
  // message is the connect nudge). Split out BEFORE the auth check because
  // isConnectionAuthError ALSO matches "no connection found".
  if (/no (?:nango )?connection found|connect it via/i.test(message)) {
    return "no_connection";
  }

  // permission — an explicit grant/approval denial (vault grant check, MCP server
  // not approved). A 403, but distinct from a provider auth 401/403 — so it must
  // precede the auth check (which also fires on 403).
  if (
    status === 403 &&
    /grant check failed|is not approved|must approve/i.test(message)
  ) {
    return "permission";
  }

  // rate_limited — the provider asked to wait (a 429). Retryable after the time
  // it named (`dispatchFailureDetail().retryAt`); outranks auth for the same
  // reason as transient below.
  if (status === 429) return "rate_limited";

  // provider_setup — the provider refuses because something is not switched
  // on ON ITS SIDE (Google: "… API has not been used in project … or it is
  // disabled. Enable it by visiting https://console.developers.google.com/…").
  // A 403, distinct from a credential refusal: reconnecting never clears it.
  if (status === 403 && PROVIDER_SETUP_MESSAGE.test(message)) {
    return "provider_setup";
  }

  // transient — timeout / upstream server error → retryable. Outranks auth so
  // a 5xx with an incidental credential word is not mis-read as reconnect.
  if (status === 408 || status >= 500) return "transient";

  // auth — credential/token failure. THE auth decision = isConnectionAuthError
  // (message-driven, status-agnostic by design — the live dead-connection shapes
  // arrive as 400/424, not only 401/403).
  if (isConnectionAuthError(message)) return "auth";

  // target_missing — a NOT_FOUND that is not a connection issue.
  if (status === 404 || args.errorCode === "not_found") return "target_missing";

  // provider — a genuine provider-side failure.
  return "provider";
}

/**
 * Teach-in-response affordance for the no-credential/no-connection error
 * family below: the connect link for the service (pod admin's one Sources page,
 * `/sources/add?step=service&service=`), or the place to start when the pod has no
 * public URL.
 */
function connectAffordance(service?: string): string {
  const link = service ? sourcesConnectUrl({ service }) : null;
  return link
    ? ` Ask the user to connect it here: ${link}`
    : " Ask the user to connect it in Sources › Add a source.";
}

// Re-exported so existing importers of `EXTERNAL_DISPATCH_SOURCE` from this
// module keep working; the canonical definition lives in the dependency-free
// leaf module below (see its docstring for why it's split out).
export { EXTERNAL_DISPATCH_SOURCE } from "./external-dispatch-constants.js";
import { refuseWorkerSendPastCeiling } from "../services/playbooks/worker-send-ceiling.js";
import { sourcesConnectUrl } from "../utils/pod-admin-origin.js";
import {
  doNotContactRefusalFor,
  readRecipientDoNotContact,
} from "../services/channels/do-not-contact.js";
import { EXTERNAL_DISPATCH_SOURCE } from "./external-dispatch-constants.js";
import {
  NOT_YOUR_ACCOUNT_MESSAGE,
  callerOwnsMessagingAccount,
  filterUnipileAccountList,
  ownedMessagingAccountIds,
  checkMessagingAccountScope,
  deriveMessagingAccountScope,
  isHostedAuthLinkCall,
} from "./messaging-account-scope.js";
import { withClaimState } from "./messaging-claim-state.js";
import { oweWithNoWrite } from "../utils/nudge-fact.js";
import { encodeFormBody } from "./form-encode.js";
import {
  LIVE_SOURCE_REFUSAL,
  toolHasLiveKind,
} from "../services/event-sync/live-verbs.js";
import {
  CODE_HOST_GITHUB,
  codeHostConnected,
  codeHostToken,
  GITHUB_API_BASE_URL,
} from "./code-host-credential.js";
import { isUuid } from "@synap-core/types/property-render";
import { askersAccountRefusal, type Asker } from "./askers-account.js";
import {
  reviewedKeyChangedMessage,
  reviewedKeyOf,
  type ReviewedKeys,
} from "./reviewed-keys.js";
import { credentialKind } from "../services/capabilities/credential-kind.js";
import {
  acceptedWays,
  describeWay,
  isOwnCredential,
  noWayConnectedMessage,
  pickOwnFirst,
  secretServesWay,
  verbAcceptedWays,
  wayKey,
  type WayAnswer,
  type WayRow,
  type WayToConnect,
} from "./ways-to-connect.js";

/**
 * Record a completed external send to the run/event spine — the UNIVERSAL SINK
 * this wave closes: every outbound messaging send / provider proxy call that
 * reaches a real external system now leaves a `{channel}.{action}.completed`
 * fact, owed in full: its delivery writes the one `events` row, then outbound
 * webhooks that list the type hear it (no rule can name it). Keyed by
 * `correlationId`, so `diagnose(correlationId)` resolves it (see
 * resolve-object-kind.ts's correlationId fallback).
 *
 * GUARANTEE (audit-is-best-effort discipline): this call is AWAITED — never
 * fire-and-forget — but its callers in this module catch a failed append and
 * log it loudly rather than letting it throw. A send this module already
 * performed is IRREVERSIBLE; some callers (`routers/hub-protocol/rest/
 * messaging.ts`, `utils/delivery-router.ts`) have NO at-most-once claim
 * around it, so a throw here would turn a completed send into a 500 that the
 * client retries — a real double-send. Only the proposal-approval path
 * (`dispatchExternalOnce`) holds a CAS `externalDispatchedAt` claim taken
 * BEFORE the send, so that path alone could safely treat an audit failure as
 * "ambiguous, keep the claim, surface APPROVAL_FAILED" — but this function is
 * shared by both, so it cannot assume the claim exists. A missing audit row
 * is recoverable (each caller logs the error); a duplicate outbound message is
 * not.
 */
export async function recordExternalAction(opts: {
  /** e.g. "gmail" / "stalwart" / "discord" / "unipile" / "nango" / "vault" / "mcp". */
  channel: string;
  /** A message sent, or a provider call made. */
  action: "send" | "action";
  userId: string;
  workspaceId?: string | null;
  agentUserId?: string | null;
  /**
   * The focus session the send was made in (`events.session_id`) — what a
   * stage worker's send ceiling counts by (`countWorkerIrreversibleSentToday`).
   */
  sessionId?: string | null;
  /** Correlates this audit row to the caller's handle — `diagnose(correlationId)`. */
  correlationId: string;
  /** What the call targeted (threadId / provider+path / tool name). */
  target: string;
  status: "sent" | "failed";
  data?: Record<string, unknown>;
}): Promise<void> {
  const clientId = getRequestGrant()?.clientId;
  await oweWithNoWrite((tx) =>
    oweEvent(tx, {
      type:
        opts.action === "send"
          ? `${opts.channel}.send.completed`
          : `${opts.channel}.action.completed`,
      subjectType: opts.channel,
      action: opts.action,
      subjectId: opts.correlationId,
      userId: opts.userId,
      workspaceId: opts.workspaceId,
      agentUserId: opts.agentUserId,
      sessionId: opts.sessionId,
      columns: {
        correlationId: opts.correlationId,
        ...(opts.agentUserId ? { isAgent: true } : {}),
        ...(clientId ? { appId: clientId } : {}),
      },
      source: EXTERNAL_DISPATCH_SOURCE,
      data: {
        target: opts.target,
        status: opts.status,
        ...opts.data,
        ...(opts.workspaceId ? { workspaceId: opts.workspaceId } : {}),
        userId: opts.userId,
      },
      delivery: "full",
    })
  );
}

export type NangoConnectionPick =
  | { ok: true; connection: SyncConnectorConnection }
  | { ok: false; reason: "no_connection" | "hint_mismatch" };

/**
 * Pick the Nango connection for a provider from the user's live connections.
 * Honors an explicit `accountHint` (matched as a substring of the connectionId,
 * e.g. the exact connection a registry row pins); with no hint, the person's
 * DEFAULT account (`defaultConnectionId`), else the FIRST (oldest) one — never
 * the newest, so adding an account does not change which one runs. A
 * connection with no reported creation time sorts after every dated one.
 *
 * A hint that matches NOTHING is a refusal (`hint_mismatch`), never a fallback:
 * the caller pinned a specific account, and silently running the call as a
 * DIFFERENT account acts on data the caller never chose.
 */
export function pickNangoConnection(
  connections: SyncConnectorConnection[],
  providerConfigKey: string,
  accountHint: string | undefined,
  defaultConnectionId?: string
): NangoConnectionPick {
  const matching = connections.filter((c) => c.provider === providerConfigKey);
  if (matching.length === 0) return { ok: false, reason: "no_connection" };
  if (accountHint) {
    const pinned = matching.find((c) => c.connectionId.includes(accountHint));
    return pinned
      ? { ok: true, connection: pinned }
      : { ok: false, reason: "hint_mismatch" };
  }
  return {
    ok: true,
    connection:
      matching.find((c) => c.connectionId === defaultConnectionId) ??
      [...matching].sort(
        (a, b) =>
          (a.createdAt?.getTime() ?? Infinity) -
          (b.createdAt?.getTime() ?? Infinity)
      )[0]!,
  };
}

/**
 * The broker connection the person marked default for this provider, read from
 * the registry — only when there is a choice to make. The dispatched tool's own
 * capability wins when several capabilities share the provider.
 */
async function defaultBrokerAccount(
  userId: string,
  connections: SyncConnectorConnection[],
  providerConfigKey: string,
  tool?: { id: string; methodOf: string | null }
): Promise<string | undefined> {
  const ids = connections
    .filter((c) => c.provider === providerConfigKey)
    .map((c) => c.connectionId);
  if (ids.length < 2) return undefined;
  const rows = await db
    .select({
      accountHint: secrets.accountHint,
      capabilityId: secrets.capabilityId,
    })
    .from(secrets)
    .where(
      and(
        eq(secrets.userId, userId),
        eq(secrets.isDefault, true),
        inArray(secrets.accountHint, ids),
        isNull(secrets.deletedAt)
      )
    )
    .orderBy(secrets.createdAt);
  let own: (typeof rows)[number] | undefined;
  if (tool && new Set(rows.map((r) => r.accountHint)).size > 1) {
    const [edge] = await db
      .select({ capabilityId: links.toId })
      .from(links)
      .where(
        and(
          eq(links.fromType, "tool"),
          eq(links.fromId, tool.methodOf ?? tool.id),
          eq(links.linkType, "member_of"),
          eq(links.toType, "capability"),
          liveLinkWhere()
        )
      )
      .limit(1);
    own = rows.find((r) => r.capabilityId === edge?.capabilityId);
  }
  return (own ?? rows[0])?.accountHint ?? undefined;
}

/**
 * Resolve the broker + the acting user's connection for one `nango://` call, or
 * the dispatch failure that explains why not. A broker fault and a failed list
 * are `unavailable` — never "no connection", which would send the user to
 * reconnect an account that is fine. A pinned connection whose credential is
 * dead is the one `auth` failure here: the user must reconnect it. Exported
 * for test.
 */
export async function resolveNangoCall(
  userId: string,
  providerConfigKey: string,
  accountHint: string | undefined,
  /** The dispatched tool, to read ITS capability's default account. */
  tool?: { id: string; methodOf: string | null }
): Promise<
  | {
      ok: true;
      broker: import("./ConnectionBroker.js").ConnectionBroker;
      connection: SyncConnectorConnection;
    }
  | { ok: false; result: TriggerProviderActionResult }
> {
  if (refusesAccountOf(userId)) {
    return { ok: false, result: accountOfAnotherResult() };
  }
  const resolved = await resolveBroker("nango");
  if (!resolved.ok) {
    return {
      ok: false,
      result: {
        success: false,
        status: 503,
        errorCode: "unavailable",
        error:
          resolved.reason === "not-configured"
            ? "No connection broker is configured on this pod"
            : `This pod's connection broker is unavailable (${resolved.reason}): ${resolved.error}`,
      },
    };
  }
  const broker = resolved.broker;
  // A pinned account (a registry row's hint is the full connection id) is read
  // by id — no per-call list of every connection. A hint that is not a whole
  // id of this user's connection falls through to the list + pick below, which
  // keeps the substring match and the `hint_mismatch` refusal.
  if (accountHint) {
    const byId = await broker.getConnectionResult(
      userId,
      providerConfigKey,
      accountHint
    );
    if (!byId.ok && byId.reason === "needs_reauth") {
      // The connection exists and its credential is dead: a reconnect, never a
      // retry. Carries the connection so the health mirror can mark it.
      return {
        ok: false,
        result: {
          success: false,
          status: 424,
          errorCode: "bad_request",
          errorClass: "auth",
          connectionId: accountHint,
          error: `Your "${providerConfigKey}" connection needs to be reconnected — its credential could not be refreshed (${byId.error}).${connectAffordance(providerConfigKey)}`,
        },
      };
    }
    if (!byId.ok) {
      return {
        ok: false,
        result: {
          success: false,
          status: 503,
          errorCode: "unavailable",
          error: `Could not read your "${providerConfigKey}" connection (${byId.reason}): ${byId.error}`,
        },
      };
    }
    if (byId.connection && byId.connection.provider === providerConfigKey) {
      return { ok: true, broker, connection: byId.connection };
    }
  }
  const listed = await broker.listConnectionsResult(userId);
  if (!listed.ok) {
    return {
      ok: false,
      result: {
        success: false,
        status: 503,
        errorCode: "unavailable",
        error: `Could not list your "${providerConfigKey}" connections (${listed.reason}): ${listed.error}`,
      },
    };
  }
  const pick = pickNangoConnection(
    listed.connections,
    providerConfigKey,
    accountHint,
    accountHint
      ? undefined
      : await defaultBrokerAccount(
          userId,
          listed.connections,
          providerConfigKey,
          tool
        )
  );
  if (!pick.ok) {
    return {
      ok: false,
      result: {
        success: false,
        status: 404,
        errorCode: "not_found",
        error:
          pick.reason === "hint_mismatch"
            ? `The selected "${providerConfigKey}" account is not among your live connections — it may have been disconnected. Pick another account or reconnect it.${connectAffordance(providerConfigKey)}`
            : `No connection found for provider "${providerConfigKey}".${connectAffordance(providerConfigKey)}`,
      },
    };
  }
  return { ok: true, broker, connection: pick.connection };
}

/**
 * Resolve a tool's EFFECTIVE credentialRef per its `authBinding`.
 *   static     → the tool's own credentialRef (unchanged).
 *   fixed      → the same, always (a company account).
 *   per_user   → the acting user's bound credential.
 *   per_agent  → the acting agent-user's bound credential.
 *   per_entity → the run's subject entity's bound credential (e.g. per client).
 *
 * Dynamic bindings resolve the tool's owning capability (`member_of` edge) then
 * read the `secrets` connection registry directly: a row for that capability whose
 * `context_type`/`context_id` match the principal (participant = user/agent id) or
 * entity (subjectId). Returns `vault://<secretId>`. Throws when the binding has no
 * bound credential or the required principal is absent — the caller turns the throw
 * into a 400 (never silently falls back to a shared cred).
 */
/**
 * Nothing is bound for this principal (or the selected connection is not one
 * of this tool's): the way to connect is NOT CONNECTED. A different class from
 * a failed read, so the method pick can try the next way on this and never on
 * a fault. Its message is the refusal a plain tool gives, unchanged.
 */
class NoBoundCredential extends Error {}

/**
 * How many of a principal's registry credentials a way to connect looks
 * through for the one that serves it (own first). A person holds one or two
 * per capability; the bound keeps the read small.
 */
const BOUND_CANDIDATES = 20;

/** The registry columns that say which way to connect a credential serves. */
type SecretWayColumns = {
  authMethod: string | null;
  accountHint: string | null;
  providerIntegrationId: string | null;
};

/**
 * A principal's registry credentials, the person's own first (the same "own"
 * as `isOwnCredential`), then one they share with the pod, then another's.
 */
function ownCredentialFirst(userId: string) {
  return [
    desc(
      drizzleSql`(${secrets.userId} = ${userId} AND NOT ${secrets.isPodWide})`
    ),
    desc(drizzleSql`(${secrets.userId} = ${userId})`),
  ];
}

async function resolveBoundCredentialRef(
  tool: Pick<ToolRow, "id" | "name" | "authBinding" | "credentialRef"> & {
    /**
     * A way to connect's row (0491): its capability is found through its
     * anchor's `member_of` edge (a way row has none of its own).
     */
    methodOf?: string | null;
  },
  ctx: {
    userId: string;
    agentUserId?: string | null;
    subjectId?: string | null;
    /**
     * Runtime 1-of-N connection pick (Wave 4). When present it is AUTHORITATIVE —
     * handled before the static/dynamic authBinding logic. A selector that
     * matches nothing THROWS (never silently falls back to a shared/default cred).
     */
    connectionSelector?: ConnectionSelector | null;
    /**
     * For a way to connect: keep only the registry credentials that serve it
     * (`secretServesWay`). Absent: every credential of the capability, as
     * before.
     */
    serves?: (secret: SecretWayColumns) => boolean;
  }
): Promise<{
  ref: string;
  accountHint?: string | null;
  /** The credential is the person's own (`isOwnCredential`), not a shared one. */
  own?: boolean;
}> {
  const capabilityToolId = tool.methodOf ?? tool.id;
  const serves = ctx.serves ?? (() => true);
  // ── Runtime connection selector (Wave 4) ────────────────────────────────────
  // An explicit connection chosen at the execute door outranks the tool's own
  // authBinding. `connectionId` picks a specific connection (verified to be THIS
  // capability's, owned by the actor, live); `contextObjectId` picks the
  // capability's connection bound to that context object. Nothing matches → throw.
  const selector = ctx.connectionSelector;
  if (selector && (selector.connectionId || selector.contextObjectId)) {
    // Resolve THIS tool's owning capability (member_of edge → capability uuid).
    const [capEdge] = await db
      .select({ capabilityId: links.toId })
      .from(links)
      .where(
        and(
          eq(links.fromType, "tool"),
          eq(links.fromId, capabilityToolId),
          eq(links.linkType, "member_of"),
          eq(links.toType, "capability")
        )
      )
      .limit(1);
    if (!capEdge) {
      throw new Error(
        `Tool "${tool.name}" is not part of a capability; a connection selector cannot be resolved.`
      );
    }

    if (selector.connectionId) {
      // The selected secret must be THIS capability's connection and not deleted.
      // It resolves when it is the actor's OWN connection OR a POD-WIDE one (0211,
      // a shared VAULT key) — never another member's private key. Guards against a
      // caller pointing the dispatcher at an unrelated / private secret.
      const [row] = await db
        .select({
          id: secrets.id,
          accountHint: secrets.accountHint,
          userId: secrets.userId,
          isPodWide: secrets.isPodWide,
          authMethod: secrets.authMethod,
          providerIntegrationId: secrets.providerIntegrationId,
        })
        .from(secrets)
        .where(
          and(
            eq(secrets.id, selector.connectionId),
            eq(secrets.capabilityId, capEdge.capabilityId),
            or(eq(secrets.userId, ctx.userId), eq(secrets.isPodWide, true)),
            isNull(secrets.deletedAt)
          )
        )
        .limit(1);
      if (!row || !serves(row)) {
        throw new NoBoundCredential(
          `Connection "${selector.connectionId}" is not a valid connection for "${tool.name}".${connectAffordance()}`
        );
      }
      // A nango:// tool's connection is a Nango ACCOUNT: keep the tool's own
      // nango ref and pin the chosen account via its hint — routing stays on the
      // live nango:// path (no provider_integrations row required). A vault:// (or
      // other) tool's connection resolves to the picked secret directly.
      if (tool.credentialRef?.startsWith("nango://")) {
        // VAULT ONLY: a pod-wide (non-own) Nango account can't be resolved for
        // another member — a pod-wide OAuth would require run-as-owner proxying
        // (explicitly out of scope). Only vault keys are shareable pod-wide.
        if (row.userId !== ctx.userId) {
          throw new Error(
            `Connection "${selector.connectionId}" is a shared account/OAuth connection, which cannot be used pod-wide for "${tool.name}". Only vault keys can be shared pod-wide.`
          );
        }
        return {
          ref: tool.credentialRef,
          accountHint: row.accountHint,
          own: isOwnCredential(row, ctx.userId),
        };
      }
      return {
        ref: `vault://${row.id}`,
        own: isOwnCredential(row, ctx.userId),
      };
    }

    // contextObjectId → the capability's connection bound to that context object.
    // Resolve the actor's OWN connection first, else a POD-WIDE (0211) shared vault
    // key for the same context — never another member's private key. Ordered
    // own-first so a member's own connection always wins over the pod-wide.
    const bound = await db
      .select({
        id: secrets.id,
        accountHint: secrets.accountHint,
        userId: secrets.userId,
        isPodWide: secrets.isPodWide,
        authMethod: secrets.authMethod,
        providerIntegrationId: secrets.providerIntegrationId,
      })
      .from(secrets)
      .where(
        and(
          eq(secrets.capabilityId, capEdge.capabilityId),
          eq(secrets.contextId, selector.contextObjectId!),
          or(eq(secrets.userId, ctx.userId), eq(secrets.isPodWide, true)),
          isNull(secrets.deletedAt)
        )
      )
      .orderBy(...ownCredentialFirst(ctx.userId))
      .limit(ctx.serves ? BOUND_CANDIDATES : 1);
    const row = bound.find(serves);
    if (!row) {
      throw new NoBoundCredential(
        `No connection bound to context object "${selector.contextObjectId}" for "${tool.name}".`
      );
    }
    if (tool.credentialRef?.startsWith("nango://")) {
      // VAULT ONLY: a pod-wide (non-own) Nango account is not resolvable for a
      // different member (pod-wide OAuth is out of scope).
      if (row.userId !== ctx.userId) {
        throw new Error(
          `The connection bound to context object "${selector.contextObjectId}" is a shared account/OAuth connection, which cannot be used pod-wide for "${tool.name}".`
        );
      }
      return {
        ref: tool.credentialRef,
        accountHint: row.accountHint,
        own: isOwnCredential(row, ctx.userId),
      };
    }
    return { ref: `vault://${row.id}`, own: isOwnCredential(row, ctx.userId) };
  }

  const binding = tool.authBinding ?? "static";
  if (usesToolCredential(binding)) {
    if (!tool.credentialRef)
      throw new NoBoundCredential(`Tool "${tool.name}" has no credential.`);
    return { ref: tool.credentialRef };
  }

  let principalType: "participant" | "entity";
  let principalId: string | null | undefined;
  if (binding === "per_user") {
    principalType = "participant";
    principalId = ctx.userId;
  } else if (binding === "per_agent") {
    principalType = "participant";
    principalId = ctx.agentUserId;
  } else if (binding === "per_entity") {
    principalType = "entity";
    principalId = ctx.subjectId;
  } else {
    // Unknown binding — never silently treat it as per_entity (defence against a
    // malformed/unmigrated value reaching the dynamic path).
    throw new Error(
      `Tool "${tool.name}" has an unknown auth binding "${binding}".`
    );
  }
  if (!principalId) {
    const need =
      principalType === "entity" ? "subject entity" : "acting principal";
    throw new NoBoundCredential(
      `Tool "${tool.name}" is bound "${binding}" but no ${need} is in context.`
    );
  }

  // per_entity resolves a SUBJECT-supplied id — verify the actor can actually see
  // that entity, so a caller can't point at an entity in a workspace they don't
  // belong to and have the dispatcher decrypt its credential.
  if (binding === "per_entity") {
    const [ent] = await db
      .select({ id: entities.id })
      .from(entities)
      .where(
        and(
          eq(entities.id, principalId),
          ownerPrivateVisibleWhere(
            entities.workspaceId,
            entities.userId,
            ctx.userId
          )
        )
      )
      .limit(1);
    if (!ent)
      throw new Error(
        `Tool "${tool.name}" subject entity is not accessible to the actor.`
      );
  }

  // The credential now lives on `secrets` (the connection registry), keyed by the
  // owning CAPABILITY + the resolved context — NOT a `provides_credential` link
  // (retired in migration 0161). First resolve THIS tool's owning capability via
  // its `member_of` edge (to_id is the capability uuid, stored as text).
  const [memberEdge] = await db
    .select({ capabilityId: links.toId })
    .from(links)
    .where(
      and(
        eq(links.fromType, "tool"),
        eq(links.fromId, capabilityToolId),
        eq(links.linkType, "member_of"),
        eq(links.toType, "capability")
      )
    )
    .limit(1);
  if (!memberEdge) {
    throw new NoBoundCredential(
      `No credential is bound to this ${
        binding === "per_entity" ? "entity" : "principal"
      } for "${tool.name}". Bind one in the capability's Authentication step.`
    );
  }

  // Map the binding's principal to the secret's context and look up the connection
  // scoped to THIS capability. Resolves the actor's OWN connection first, else a
  // POD-WIDE (0211) shared vault key for the same context — own wins.
  // NEVER falls back to an unrelated secret or another member's private key. This
  // branch always yields a `vault://` ref, so widening stays VAULT ONLY by design.
  const bound = await db
    .select({
      id: secrets.id,
      userId: secrets.userId,
      isPodWide: secrets.isPodWide,
      authMethod: secrets.authMethod,
      accountHint: secrets.accountHint,
      providerIntegrationId: secrets.providerIntegrationId,
    })
    .from(secrets)
    .where(
      and(
        eq(secrets.capabilityId, memberEdge.capabilityId),
        eq(secrets.contextType, principalType),
        eq(secrets.contextId, principalId),
        or(eq(secrets.userId, ctx.userId), eq(secrets.isPodWide, true)),
        isNull(secrets.deletedAt)
      )
    )
    .orderBy(...ownCredentialFirst(ctx.userId))
    .limit(ctx.serves ? BOUND_CANDIDATES : 1);
  const row = bound.find(serves);
  if (!row) {
    throw new NoBoundCredential(
      `No credential is bound to this ${
        binding === "per_entity" ? "entity" : "principal"
      } for "${tool.name}". Bind one in the capability's Authentication step.`
    );
  }
  return { ref: `vault://${row.id}`, own: isOwnCredential(row, ctx.userId) };
}

// ── External messaging send ──────────────────────────────────────────────────

/** What an AI post to an outside channel carries, on its request too. */
export interface AiDelivery {
  postId: string;
  workspaceId: string;
  agentUserId: string | null;
}

export interface SendExternalMessageInput {
  /**
   * The conversation thread id (external platform id). Optional when
   * `channelId` names the channel: a person's channel opened at the first
   * draft has no chat id until its first send.
   */
  threadId?: string | null;
  /**
   * The person's channel to send on (channels wave, lane D). When given, the
   * send is filed and delivered ON THAT CHANNEL: the proposal carries it
   * (`data.channelId`), and the message lands in it as an outbound row.
   */
  channelId?: string | null;
  /** The account that sends (Unipile/Stalwart account id). */
  accountId: string;
  /** Message body. */
  body: string;
  /** The user performing the send. */
  userId: string;
  /**
   * The AI-agent identity, when this send is agent-initiated. Threaded to the
   * capability-execution gate so an agent run (no owner-bypass) routes to
   * `propose` instead of dispatching. ABSENT (the long-standing case for every
   * caller today) → owner send → the gate is skipped and the send dispatches
   * directly, BYTE-IDENTICAL to before W3b.
   */
  agentUserId?: string | null;
  /** Acting workspace — routes a `propose` verdict's proposal + grant lookup. */
  workspaceId?: string | null;
  /** Optional session/playbook context for the gate's proposal payload + audit. */
  sessionId?: string | null;
  playbookId?: string | null;
  /**
   * BYPASS CONTRACT (W3b): set ONLY by the `messaging.external.send` proposal
   * executor (the send is already past governance at proposal-approval time).
   * When `true`, the capability-execution gate is SKIPPED and the send dispatches
   * directly, exactly once — so an already-approved proposal never double-gates.
   * No external/untrusted caller may supply it.
   */
  alreadyApproved?: boolean;
  /**
   * The OUTER capability gate decided this send needs the person's review
   * (`execute-capability.ts`, SELF_GATED_BUILTIN_VERBS), or it runs inside an
   * automation. The send is then filed as a `messaging.external.send`
   * proposal, whoever asked: never sent directly. Tighten-only.
   */
  mustPropose?: boolean;
  /**
   * An AI post of a space going to an outside channel (`delivery-router.ts`):
   * recorded as written by the AI, counted by `postId`, and beyond the key's
   * grant it asks instead of being refused.
   */
  delivery?: AiDelivery | null;
  /** Why the outer gate asked for review (`proposals.governance_reason`). */
  governanceReason?: string | null;
  /** What a pod app asked, for the approval screen (intent actions). */
  intentRequest?: Record<string, unknown> | null;
  /** The approved proposal this send replays (the executor): stamped on the row. */
  proposalId?: string | null;
  /** Who drafted it, carried from the proposal onto the message row. */
  draftedBy?: DraftedBy | null;
  /**
   * The rules the playbook run that drafted it used (slice 1b of design
   * b199a3a4), carried from the proposal onto the message row. Set ONLY by the
   * `messaging.external.send` executor (the stamp the pod filed with the
   * proposal); a fresh send is stamped here from its `sessionId`'s run, never
   * from a caller-supplied value.
   */
  guidance?: SendGuidanceStamp | null;
  /**
   * A subject line the caller gave (email). Recorded on the proposal (the
   * person reads it before approving) and on the message row. The connectors'
   * send takes the body only and derives their own reply envelope, so no
   * provider receives it yet: said here and in the verb's description.
   */
  subject?: string | null;
}

export interface SendExternalMessageResult {
  success: boolean;
  /** The sent message row id, when successfully mirrored. */
  messageId?: string;
  /**
   * External platform message id — recorded by the proposal-approval path into
   * `proposal.data.materialized` so a retry is a no-op.
   */
  externalId?: string;
  /**
   * Set when the capability-execution gate routed an AGENT send to a reviewable
   * proposal instead of dispatching it. The message was NOT sent; on approval the
   * `messaging.external.send` executor re-enters with `alreadyApproved`.
   */
  proposed?: boolean;
  /** The created `capability/run` proposal id when `proposed === true`. */
  proposalId?: string;
  /** Why a gated send did not go out ("Nothing ran …"). */
  error?: string;
  /** An agent refused on a not-enabled messaging tool: the enable request filed. */
  enableProposal?: CapabilityEnableOffer;
  /**
   * The correlationId stamped on this send's `{channel}.send.completed` audit
   * event (see `recordExternalAction`) — pass to `diagnose(correlationId)` to
   * resolve the send. Set only on an actually-dispatched (non-gated) send.
   */
  correlationId?: string;
  /**
   * P1: machine-readable failure class, stamped alongside the human error on a
   * `success:false` result so the caller can derive a next action. Absent on
   * success / propose.
   */
  errorClass?: FailureErrorClass;
  /** P1: the provider/platform the failed send targeted (for the action label). */
  providerRef?: string;
  /** A `missing_field` refusal of a channel send: what is missing. */
  missing?: "profile" | "provider_id";
  /** A channel send: the channel the message landed in (another one when its chat was already held). */
  channelId?: string;
  /** A channel send: the provider's chat id. */
  chatId?: string;
  /** A channel send: the provider's message id (may be null on a provider that gives none). */
  externalMessageId?: string | null;
  /** A channel send: it started the chat. */
  first?: boolean;
  /**
   * Filed but HELD: the person is not reachable yet (not a LinkedIn
   * connection). The proposal keeps the text; it is sendable once they connect.
   */
  held?: HeldSend;
}

/**
 * Send a message through the correct messaging connector (Unipile for LinkedIn /
 * WhatsApp / Gmail, Stalwart for self-hosted email), then mirror the outbound
 * message into the DB inbox so the conversation history is complete.
 */
/**
 * The guidance stamp of a send made in `sessionId` (see
 * `SendExternalMessageInput.guidance`). Never throws: a failed read is stamped
 * `unavailable`, never left absent (absent reads as "no rules").
 */
async function stampSendGuidance(
  sessionId: string | null | undefined
): Promise<SendGuidanceStamp | null> {
  if (!sessionId) return null;
  try {
    const { readSendGuidance } =
      await import("../services/playbooks/playbook-guidance.js");
    return await readSendGuidance(sessionId);
  } catch (err) {
    logger.warn(
      { err, sessionId },
      "send: the drafting run's rules could not be read; stamped unavailable"
    );
    return {
      status: "unavailable",
      runId: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function sendExternalMessage(
  input: SendExternalMessageInput
): Promise<SendExternalMessageResult> {
  const { accountId, body, userId } = input;

  // A send that names the person's CHANNEL (the one door for apps, agents and
  // automations): it is filed and delivered on that channel.
  let sendChannel = input.channelId
    ? await loadSendChannel(input.channelId)
    : null;
  // An approved send whose pending channel was retired meanwhile (its chat
  // was already held by another channel of the person) goes to that one.
  if (sendChannel && sendChannel.status !== "active" && input.alreadyApproved) {
    sendChannel = (await successorChannel(sendChannel)) ?? sendChannel;
  }
  if (
    input.channelId &&
    (!sendChannel ||
      sendChannel.channelType !== ChannelType.EXTERNAL ||
      sendChannel.status !== "active")
  ) {
    return {
      success: false,
      error: "That conversation does not exist or was archived.",
      errorClass: "target_missing",
    };
  }
  // A message on a person's channel goes out through the channel OWNER's
  // account, as them: nobody else files (or approves) a send through it.
  // Refused before the gate, so nothing is filed.
  if (sendChannel && sendChannel.userId !== userId) {
    return {
      success: false,
      error: "Only the person whose conversation this is can send in it.",
      errorClass: "permission",
      providerRef: sendChannel.externalSource ?? undefined,
    };
  }
  const threadId = input.threadId ?? sendChannel?.externalId ?? null;

  // A TRIAL run (the rule lab) never sends and never files a send, whoever
  // asks: refused before anything is filed. A session that cannot be read
  // refuses too. An approved replay was filed outside any trial.
  if (!input.alreadyApproved) {
    const trial = await trialSessionWriteRefusal(input.sessionId);
    if (trial) {
      return { success: false, error: trial, errorClass: "permission" };
    }
  }

  // The rules the drafting run used, stamped by the POD from the session's
  // run (never from the caller): on the proposal it files and on the message
  // it records. An approved replay carries the stamp filed with its proposal.
  const guidance = input.alreadyApproved
    ? (input.guidance ?? null)
    : await stampSendGuidance(input.sessionId);

  // Resolve the EXTERNAL channel to route to the correct connector provider
  // (stalwart vs unipile vs gmail). Same resolution the immediate REST path
  // already does.
  const linkedChannel = sendChannel
    ? sendChannel
    : threadId
      ? await db.query.channels.findFirst({
          where: and(
            eq(channels.channelType, ChannelType.EXTERNAL),
            eq(channels.externalId as any, threadId)
          ),
          columns: {
            id: true,
            externalSource: true,
            externalId: true,
            workspaceId: true,
            contextObjectType: true,
            contextObjectId: true,
            metadata: true,
          },
        })
      : undefined;
  if (!threadId && !sendChannel) {
    return {
      success: false,
      error: "Nothing to send to: name the person's channel or a thread.",
      errorClass: "validation",
    };
  }

  // The calling key's grant (task d890410b). A send through the person's
  // connected account is `messaging.send` — a verb only `*` or a pattern that
  // names it grants — in the space of the conversation's channel, never the
  // caller's (a pod-wide or unmirrored thread is pod scope: a key pinned to a
  // space fails closed). A person's own key is bounded too (that branch has
  // no gate). No grant (a signed-in session, a job) → no-op. An approved
  // replay was bounded when it was filed.
  // A channel bound to a person follows the person (channels wave): the key
  // may also send when it reads that person and may send in the space it acts
  // in (`messagingSendGrantVerdict`).
  // Beyond the grant, an AGENT asks (founder, 2026-11-03): on a person's
  // channel the key may read, its send is FORCED to a proposal below
  // (`beyondGrant`, the `mustPropose` path: the gate still runs, so a "Never"
  // or a policy deny holds, and a `run` it would allow becomes a review).
  // Nothing is sent until the channel's owner approves it. Every other key
  // beyond its grant is refused here, before the gate, so nothing is filed.
  let beyondGrant = false;
  if (!input.alreadyApproved) {
    if (sendChannel) {
      const verdict = await messagingSendGrantVerdict({
        channel: sendChannel,
        userId,
        agentUserId: input.agentUserId ?? null,
        actingWorkspaceId: input.workspaceId ?? null,
      });
      if (verdict && !verdict.proposeOnly) {
        return { success: false, error: verdict.denial };
      }
      beyondGrant = !!verdict;
    } else {
      const denial = await grantWriteDenial({
        subjectType: "messaging",
        action: "send",
        workspaceId: linkedChannel?.workspaceId ?? null,
      });
      if (denial && !input.delivery) return { success: false, error: denial };
      beyondGrant = !!denial;
    }
  }

  // Do not contact (founder, 2026-11-09): when a mark holds for the
  // conversation's one recipient (the person it is bound to, or any marked
  // record of their addresses: `services/channels/do-not-contact.ts`),
  // NOTHING goes to them, whoever asks (a person, an app, an agent, an
  // automation). Refused before the gate, so nothing is filed; and on an
  // approved replay too, since the mark may have been set after the send was
  // filed. The refusal names the person only to a sender who may read them.
  const doNotContact = await readRecipientDoNotContact(linkedChannel);
  if (doNotContact) {
    return {
      success: false,
      error: await doNotContactRefusalFor(doNotContact, {
        userId,
        agentUserId: input.agentUserId ?? null,
      }),
      errorClass: "do_not_contact",
      providerRef: linkedChannel?.externalSource ?? undefined,
    };
  }

  const provider = linkedChannel?.externalSource ?? undefined;
  const appSend = !!getRequestGrant()?.clientId;
  const mustPropose = !!input.mustPropose || beyondGrant;
  // Someone other than the person at their controls asks (an agent, an app, an
  // automation): the send is judged by the gate below, never made straight.
  const asked =
    !input.alreadyApproved && (!!input.agentUserId || appSend || mustPropose);
  const connector = await getMessagingConnector(provider);
  // No account to send from: a message ASKED FOR on a person's channel is
  // kept as a request, HELD, so its text is not lost. It goes nowhere until
  // the person approves it, and that approval looks for the account again.
  const accountHold =
    asked && sendChannel
      ? await noAccountHoldAtFiling(sendChannel, connector, input.accountId)
      : null;
  if (!connector && !accountHold) {
    // P1: a `no_connection` next action ("Connect <provider>").
    return {
      success: false,
      error: noAccountToSendFrom(provider),
      errorClass: "no_connection",
      providerRef: provider,
    };
  }

  // Stage worker ceiling (work model L4): a send made inside a worker's
  // session — auto, to be filed, or an approved replay — is not made past the
  // day's irreversible-send ceiling (see worker-send-ceiling.ts).
  const ceiling = await refuseWorkerSendPastCeiling({
    sessionId: input.sessionId,
    replay: !!input.alreadyApproved,
  });
  if (ceiling) {
    return {
      success: false,
      error: ceiling.message,
      errorClass: "transient",
      providerRef: provider,
    };
  }

  // ── Capability-execution gate (W3b: messaging-send under the ONE gate) ────────
  // Messaging-send is now governed by the SAME `gateCapabilityExecution` that
  // governs `triggerProviderAction` (the provider-tool door). A messaging
  // connector has no `tools` row (it is resolved per-call from DB/vault/env), so
  // the gate is keyed off a `messaging://<provider>` capability identity resolved
  // here (see `gateMessagingSend`).
  //
  // BYPASS: an OWNER send (no `agentUserId`) or an already-approved proposal
  // re-entry (`alreadyApproved`) SKIPS the gate and dispatches directly, exactly
  // once — BYTE-IDENTICAL to pre-W3b behavior. Only an AGENT send (agentUserId
  // present) is gated: approved+grant+exec-mode → run, else → propose/deny.
  // A POD APP's send is gated too, person token included (grant `clientId`,
  // no agent): the gate's app outward floor proposes it (decision 4A), and the
  // owner branch would have sent it with no review.
  // A LinkedIn account that used today's limit, or that LinkedIn paused for
  // the day, files the message HELD, whoever sends it (a person too): kept
  // with its text, sendable again from `until`
  // (`services/channels/linkedin-account-limits.ts`).
  const limitHold =
    sendChannel && !input.alreadyApproved
      ? await linkedinHoldAtFiling(sendChannel, input.accountId)
      : null;
  if (
    (input.agentUserId || appSend || mustPropose || limitHold) &&
    !input.alreadyApproved
  ) {
    // The reach check at FILING (CRM Messages contract b4f8c2cd, B): a
    // LinkedIn first message to someone who is not a connection, or who has
    // no LinkedIn profile on file (plan 8032a127 D1), is HELD, never
    // refused: filed as a proposal with `data.held` and the next step named,
    // so the draft is kept and shown. It becomes sendable once they connect;
    // a missing profile, on an approval after the person fixes their record
    // (`services/channels/held-sends.ts`). Same rule as at dispatch
    // (`readChannelReach`); a failed read files as before. An ungated send
    // skips it: the dispatch check runs straight after.
    let held: HeldSend | null = accountHold;
    if (sendChannel && connector && !held) {
      const unreachable = await reachHoldAtFiling({
        channel: sendChannel,
        connector,
        namedAccountId: input.accountId,
      });
      if (unreachable)
        held = heldSend(
          unreachable.error,
          new Date(),
          unreachable.errorClass === "missing_field"
            ? "missing_field"
            : "not_connected",
          unreachable.missing
        );
    }
    held = held ?? limitHold;
    const gateResult = await gateMessagingSend({
      ...input,
      // An AI post asks as the agent that wrote it.
      agentUserId: input.agentUserId ?? input.delivery?.agentUserId ?? null,
      guidance,
      // A held send is filed, never dispatched (it would fail): a `run` the
      // gate would allow becomes a review, like every other mustPropose.
      mustPropose: mustPropose || !!held,
      threadId,
      provider,
      sendChannel,
      held,
    });
    if (gateResult.kind === "deny") {
      // Say why nothing was sent (this used to return a bare `success: false`),
      // and hand an agent the enable request it filed, if any.
      return {
        success: false,
        error: gateResult.reason,
        ...(gateResult.enableProposal
          ? { enableProposal: gateResult.enableProposal }
          : {}),
      };
    }
    if (gateResult.kind === "propose") {
      return {
        success: false,
        proposed: true,
        proposalId: gateResult.proposalId,
        // Held is a SUCCESS of filing, not a failure: no errorClass.
        ...(held && sendChannel ? { held, channelId: sendChannel.id } : {}),
      };
    }
    if (gateResult.kind === "dry-run") {
      // No external side effect — report success without sending or mirroring.
      return { success: true };
    }
    // gateResult.kind === "run" → fall through and dispatch.
  }
  // A held send never gets here (the gate files it); nothing goes out
  // without a connector.
  if (!connector || accountHold) {
    return {
      success: false,
      error: noAccountToSendFrom(provider),
      errorClass: "no_connection",
      providerRef: provider,
    };
  }

  if (sendChannel) {
    return sendOnChannel({
      input: { ...input, guidance },
      channel: sendChannel,
      connector,
      provider,
    });
  }

  // No channel: the thread is the target (the guard above refused neither).
  if (!threadId) {
    return {
      success: false,
      error: "Nothing to send to: name the person's channel or a thread.",
      errorClass: "validation",
    };
  }
  // The account is the caller's own, whichever door named it: a send by
  // thread alone has no channel to scope it, so it is checked here.
  if (requestMayNotUse(userId, input.proposalId)) {
    return {
      success: false,
      error: accountRefusalMessage(),
      errorClass: "permission",
      providerRef: provider,
    };
  }
  if (connector.requiresAccount()) {
    if (!accountId) {
      return {
        success: false,
        error: "Name the account to send from; nothing was sent.",
        errorClass: "validation",
        providerRef: provider,
      };
    }
    if (!(await callerOwnsMessagingAccount(userId, accountId))) {
      return {
        success: false,
        error: NOT_YOUR_ACCOUNT_MESSAGE,
        errorClass: "permission",
        providerRef: provider,
      };
    }
  }
  // A LinkedIn account counts this message against its day (and pauses on
  // LinkedIn's "slow down"); a hold, or a count that could not be taken, is
  // a definite not-sent.
  const linkedinAccount = await linkedinAccountOf(userId, accountId);
  if (linkedinAccount) {
    const guarded = await guardLinkedinAction({
      accountRowId: linkedinAccount.id,
      kind: "message",
      call: async () => {
        try {
          await connector.sendMessage(accountId, threadId, body);
          return null;
        } catch (err) {
          return err instanceof Error ? err : new Error(String(err));
        }
      },
      refusalOf: (err) =>
        err
          ? { status: providerStatusOf(err.message), message: err.message }
          : null,
    });
    if ("uncounted" in guarded) {
      return {
        success: false,
        error: LINKEDIN_UNCOUNTED,
        errorClass: "transient",
        providerRef: provider,
      };
    }
    if ("held" in guarded) {
      return {
        success: false,
        error: guarded.held.reason,
        errorClass: "transient",
        providerRef: provider,
        held: guarded.held,
      };
    }
    if (guarded.result) {
      // LinkedIn said "slow down" (the guard paused the account): a definite
      // not-sent, held with the account. Any other failure throws as before.
      if (!guarded.paused) throw guarded.result;
      const message = guarded.result.message;
      return {
        success: false,
        error: guarded.paused.reason,
        errorClass: classifyDispatchFailure({
          status: providerStatusOf(message),
          message,
        }),
        providerRef: provider,
        held: guarded.paused,
      };
    }
  } else {
    await connector.sendMessage(accountId, threadId, body);
  }

  // Mirror the outbound message into the messages table.
  let messageId: string | undefined;
  if (linkedChannel) {
    // Canonical tamper-hash: computeMessageHash(id, content) — the ONE formula
    // (see message-hash.ts). Generate the id up front so the stored hash matches
    // the row's id.
    const msgId = randomUUID();
    const msgHash = computeMessageHash(msgId, body);

    // Keystone fact, owed with the insert (W-b): `message.sent`, in the
    // mirror insert's own transaction, ONLY when it landed a NEW row
    // (`onConflictDoNothing` no-op means a redelivered producer already owed
    // this fact).
    const channelId = linkedChannel.id;
    const { msg, owed } = await db.transaction(async (tx) => {
      const [msg] = await tx
        .insert(messages)
        .values({
          id: msgId,
          channelId,
          userId,
          // Who WROTE it: an AI post says so, whoever approved it.
          ...(input.delivery
            ? {
                role: MessageRole.ASSISTANT,
                authorType: MessageAuthorType.AI_AGENT,
                metadata: {
                  proactiveAi: true,
                  deliveryPostId: input.delivery.postId,
                  agentUserId: input.delivery.agentUserId,
                } as (typeof messages.$inferInsert)["metadata"],
              }
            : {
                role: MessageRole.USER,
                authorType: MessageAuthorType.HUMAN,
              }),
          messageCategory: MessageCategory.CHAT,
          content: body,
          hash: msgHash,
        })
        .onConflictDoNothing()
        .returning({ id: messages.id });
      if (!msg?.id) return { msg, owed: null };
      const owed = await oweMessageEvent(tx, {
        type: "message.sent",
        userId,
        channelId,
        messageId: msg.id,
        workspaceId: input.workspaceId ?? null,
        data: { provider, accountId },
      });
      return { msg, owed };
    });
    await dispatchMessageEvent(owed);

    messageId = msg?.id;
  }

  // Universal-sink audit append (this wave): every confirmed dispatch (owner
  // send OR an approved-proposal re-entry) now leaves a `{channel}.send.
  // completed` event — the gap where an outbound message left no run/event
  // and was unresolvable by `diagnose`.
  // audit is best-effort: append failure is logged, never fails a completed send
  // (see `recordExternalAction`'s docstring).
  const correlationId = randomUUID();
  try {
    await recordExternalAction({
      channel: provider ?? "messaging",
      action: "send",
      userId,
      workspaceId: input.workspaceId ?? null,
      agentUserId: input.agentUserId ?? null,
      sessionId: input.sessionId ?? null,
      correlationId,
      target: threadId,
      status: "sent",
      // Ids only, never the text or a recipient's name: this line names no
      // request, so the request rule cannot narrow who reads it.
      data: {
        accountId,
        messageId: messageId ?? null,
        ...(input.delivery ? { deliveryPostId: input.delivery.postId } : {}),
      },
    });
  } catch (err) {
    logger.error(
      {
        err,
        channel: provider ?? "messaging",
        action: "send",
        correlationId,
        target: threadId,
      },
      "recordExternalAction failed after a completed sendMessage — audit row missing, send was NOT retried"
    );
  }

  if (input.delivery) {
    // Lazy: it reads this module's constants and files through the gate.
    const { noticeFirstOutsidePost } =
      await import("../services/delivery-settings.js");
    await noticeFirstOutsidePost({
      workspaceId: input.delivery.workspaceId,
      provider: provider ?? "messaging",
      channelRef: threadId,
    });
  }

  return { success: true, messageId, correlationId };
}

/**
 * The HTTP status a messaging connector's error carries ("<what> failed:
 * 429 — …", `UnipileConnector` `failure`, `StalwartConnector`), 0 when the
 * provider never answered (a timeout, a network error) or the error says
 * nothing of a status.
 */
const providerStatusOf = (message: string): number =>
  Number(/failed: (\d{3})\b/.exec(message)?.[1] ?? 0);

/**
 * The account a LinkedIn message filed on this channel would go out from,
 * when it may not act today: the hold it is filed under. No account (or not
 * a LinkedIn one): null, the send door decides as before.
 */
async function linkedinHoldAtFiling(
  channel: SendChannel,
  named: string | null | undefined
): Promise<HeldSend | null> {
  const accountId = await resolveSendAccount(channel, named);
  if (!accountId) return null;
  const account = await linkedinAccountOf(channel.userId, accountId);
  return account ? linkedinActionBlock(account.id, "message") : null;
}

/**
 * The hold of a message asked for on a person's channel when its owner has no
 * account to send it from: no messaging service set up, or none of theirs
 * connected on the tool. Several connected accounts are not "none". Null when
 * there is one.
 */
async function noAccountHoldAtFiling(
  channel: SendChannel,
  connector: MessagingConnector | null,
  named: string | null | undefined
): Promise<HeldSend | null> {
  if (connector) {
    if (!connector.requiresAccount()) return null;
    if (await resolveSendAccount(channel, named)) return null;
    if (await hasConnectedAccount(channel)) return null;
  }
  return heldSend(
    noAccountToSendFrom(channel.externalSource),
    new Date(),
    "no_connection"
  );
}

/**
 * Deliver a send that names the person's channel (channels wave, lane D):
 * the account the channel's owner holds, the plan (attendee,
 * 1st-degree check, start or continue the chat, the outbound row, events),
 * then the same `{channel}.send.completed` audit every dispatch leaves.
 */
async function sendOnChannel(args: {
  input: SendExternalMessageInput;
  channel: SendChannel;
  connector: MessagingConnector;
  provider: string | undefined;
}): Promise<SendExternalMessageResult> {
  const { input, channel, connector } = args;
  const provider = args.provider ?? "unipile";
  // A message goes out through the channel OWNER's account, as them: nobody
  // else sends (or approves a send) through it.
  if (channel.userId !== input.userId) {
    return {
      success: false,
      error: "Only the person whose conversation this is can send in it.",
      errorClass: "permission",
      providerRef: provider,
    };
  }
  // Whatever the connector: a mailbox behind a bridge is a person's too.
  if (requestMayNotUse(channel.userId, input.proposalId)) {
    return {
      success: false,
      error: accountRefusalMessage(),
      errorClass: "permission",
      providerRef: provider,
    };
  }
  let accountId = "";
  // The sending account, when it is a LinkedIn one: its day is counted.
  let linkedinRowId: string | null = null;
  let plan!: Awaited<ReturnType<typeof planChannelSend>>;
  // Before anything is sent: the account, then continue the chat or start it
  // (attendee resolved, 1st-degree check). Everything here is a read: a
  // failure (a provider 5xx or 429, a timeout, a database error) is a
  // DEFINITE not-sent, so it is returned, never thrown — a throw would keep
  // the approval's at-most-once claim and refuse every retry.
  try {
    if (connector.requiresAccount()) {
      const resolved = await resolveSendAccount(channel, input.accountId);
      if (!resolved) {
        // Several accounts, or a named one that is gone, is not "none": it
        // says so, and the message is not held for a connection.
        const others = await hasConnectedAccount(channel);
        const tool = humanizeToken(provider);
        const named =
          input.accountId || typeof channelMeta(channel).accountId === "string";
        return {
          success: false,
          error: !others
            ? noAccountToSendFrom(provider)
            : named
              ? `The ${tool} account this message was to go out from is no longer connected, so it was not sent. Ask for it again, naming the account to send from.`
              : `Several ${tool} accounts of yours are connected and this message names none, so it was not sent. Ask for it again, naming the account to send from.`,
          errorClass: others ? "validation" : "no_connection",
          providerRef: provider,
        };
      }
      accountId = resolved;
      linkedinRowId =
        (await linkedinAccountOf(channel.userId, accountId))?.id ?? null;
    }
    plan = await planChannelSend({ channel, connector, accountId });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = providerStatusOf(message);
    logger.warn(
      { err, channelId: channel.id, provider },
      "channel send: a read before the send failed; nothing was sent"
    );
    const held = linkedinRowId
      ? await holdOnThrottle(linkedinRowId, { status, message })
      : null;
    return {
      success: false,
      error: `Nothing was sent: ${humanizeToken(provider)} could not be read before sending (${redactForStorage(message, 160)}).`,
      errorClass: status
        ? classifyDispatchFailure({ status, message })
        : "transient",
      providerRef: provider,
      ...(held ? { held, channelId: channel.id } : {}),
    };
  }
  if (!plan.ok) {
    return {
      success: false,
      error: plan.error,
      errorClass: plan.errorClass,
      providerRef: plan.providerRef ?? provider,
      ...(plan.missing ? { missing: plan.missing } : {}),
    };
  }
  // THE provider call. The provider REFUSING it (an HTTP 4xx answer: a rate
  // limit, a bad request, a lost connection) is a DEFINITE not-sent: it is
  // returned, so the approval executor releases its at-most-once claim and a
  // retry can run. Any other throw (a timeout, a network error, a 5xx that
  // may come after the provider acted, a 2xx it could not read) is AMBIGUOUS:
  // it propagates, and the executor keeps its claim.
  const ready = plan;
  const callProvider = async (): Promise<
    | { sent: { chatId: string; externalMessageId: string | null } }
    | { refused: { status: number; message: string } }
  > => {
    try {
      if (ready.kind === "continue") {
        const sent = await connector.sendMessage(
          accountId,
          ready.chatId,
          input.body
        );
        return {
          sent: {
            chatId: ready.chatId,
            externalMessageId: (sent && sent.messageId) || null,
          },
        };
      }
      const started = await connector.startChat!(
        accountId,
        ready.attendee,
        input.body
      );
      return {
        sent: { chatId: started.chatId, externalMessageId: started.messageId },
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = providerStatusOf(message);
      if (status < 400 || status >= 500) throw err;
      return { refused: { status, message } };
    }
  };
  // A LinkedIn account spends one action of its day right before the send
  // (`guardLinkedinAction`): past its limit (or while LinkedIn paused it)
  // the message is HELD, not sent; a count that could not be taken is a
  // definite not-sent too; LinkedIn saying "slow down" pauses the account
  // and this message waits with it, never retried by itself.
  let attempt: Awaited<ReturnType<typeof callProvider>>;
  let paused: HeldSend | null = null;
  if (linkedinRowId) {
    const guarded = await guardLinkedinAction({
      accountRowId: linkedinRowId,
      kind: "message",
      call: callProvider,
      refusalOf: (a) => ("refused" in a ? a.refused : null),
    });
    if ("uncounted" in guarded) {
      return {
        success: false,
        error: LINKEDIN_UNCOUNTED,
        errorClass: "transient",
        providerRef: provider,
      };
    }
    if ("held" in guarded) {
      return {
        success: false,
        error: guarded.held.reason,
        errorClass: "transient",
        providerRef: provider,
        held: guarded.held,
        channelId: channel.id,
      };
    }
    attempt = guarded.result;
    paused = guarded.paused;
  } else {
    attempt = await callProvider();
  }
  if ("refused" in attempt) {
    const { status, message } = attempt.refused;
    logger.warn(
      { message, channelId: channel.id, provider, status },
      "channel send: the provider refused the message; nothing was sent"
    );
    return {
      success: false,
      error: `Nothing was sent: ${humanizeToken(provider)} refused the message (${redactForStorage(message, 160)}).`,
      errorClass: classifyDispatchFailure({ status, message }),
      providerRef: provider,
      ...(paused ? { held: paused, channelId: channel.id } : {}),
    };
  }
  const { chatId, externalMessageId } = attempt.sent;
  // The message went out: from here a failure to RECORD it is logged, never
  // reported as "not sent" (that would invite a second send).
  let recorded: { channelId: string; messageId: string | undefined } = {
    channelId: channel.id,
    messageId: undefined,
  };
  try {
    recorded = await recordChannelSend({
      channel,
      chatId,
      externalMessageId,
      started: plan.kind === "start" ? { attendee: plan.attendee } : null,
      accountId,
      body: input.body,
      userId: input.userId,
      workspaceId: input.workspaceId ?? null,
      proposalId: input.proposalId ?? null,
      draftedBy: input.draftedBy ?? null,
      guidance: input.guidance ?? null,
      subject: input.subject ?? null,
    });
  } catch (err) {
    logger.error(
      { err, channelId: channel.id, chatId, externalMessageId },
      "channel send: the message was SENT but not recorded in its channel; not retried"
    );
  }
  const delivered = {
    channelId: recorded.channelId,
    messageId: recorded.messageId,
    chatId,
    externalMessageId,
    first: plan.kind === "start",
  };
  const correlationId = randomUUID();
  try {
    await recordExternalAction({
      channel: provider,
      action: "send",
      userId: input.userId,
      workspaceId: input.workspaceId ?? null,
      agentUserId: input.agentUserId ?? null,
      sessionId: input.sessionId ?? null,
      correlationId,
      target: delivered.chatId,
      status: "sent",
      data: {
        accountId,
        channelId: delivered.channelId,
        messageId: delivered.messageId ?? null,
        externalMessageId: delivered.externalMessageId,
        proposalId: input.proposalId ?? null,
      },
    });
  } catch (err) {
    logger.error(
      { err, channel: provider, correlationId, target: delivered.chatId },
      "recordExternalAction failed after a completed channel send — audit row missing, send was NOT retried"
    );
  }
  return {
    success: true,
    messageId: delivered.messageId,
    correlationId,
    channelId: delivered.channelId,
    chatId: delivered.chatId,
    externalMessageId: delivered.externalMessageId,
    first: delivered.first,
  };
}

/**
 * ONE UNDECIDED SEND PER PERSON'S CHANNEL (plan 8032a127 D2; decision Q3, 17
 * Nov 2026). The undecided send already on `channelId` for its owner
 * (pending, or failed and never dispatched: `externalDispatchedAt` is the
 * at-most-once claim), newest pending first; null when there is none.
 *
 * Its AUTHOR filing again revises it in place, through the normal author rung
 * ({@link reviseOwnUndecidedSend}). Anyone else's send, or a revise that fails,
 * is filed as a new row that ends this one (`endReplacedProposal`).
 */
export async function undecidedSendOn(input: {
  ownerUserId: string;
  channelId: string;
}): Promise<{ id: string; agentUserId: string | null } | null> {
  const [row] = await db
    .select({ id: proposals.id, agentUserId: proposals.agentUserId })
    .from(proposals)
    .where(
      and(
        eq(proposals.proposalType, "messaging.external.send"),
        eq(proposals.targetType, "messaging"),
        eq(proposals.targetId, input.channelId),
        eq(proposals.subjectUserId, input.ownerUserId),
        inArray(proposals.status, [...UNDECIDED_PROPOSAL_STATUSES]),
        isNull(proposals.externalDispatchedAt)
      )
    )
    .orderBy(
      drizzleSql`CASE WHEN ${proposals.status} = ${ProposalStatus.PENDING} THEN 0 ELSE 1 END`,
      desc(proposals.createdAt)
    )
    .limit(1);
  return row ?? null;
}

/**
 * The author's new words on its own undecided send: the one revise door, its
 * author rung (the acting agent is the row's author), only the words. A
 * failed row reopens for review. True when it landed; false when the revise
 * refused (decided meanwhile, a payload refusal): the caller files instead.
 */
async function reviseOwnUndecidedSend(input: {
  proposalId: string;
  ownerUserId: string;
  authorAgentUserId: string;
  body: string;
  subject: string | null;
}): Promise<boolean> {
  const { mergeProposalRevision } =
    await import("../services/proposals/proposals-service.js");
  try {
    await mergeProposalRevision({
      proposalId: input.proposalId,
      patch: {
        kind: "envelope",
        fields: {
          body: input.body,
          ...(input.subject !== null ? { subject: input.subject } : {}),
        },
      },
      actorId: input.ownerUserId,
      actingAgentUserId: input.authorAgentUserId,
    });
  } catch (err) {
    logger.warn(
      { err, proposalId: input.proposalId },
      "send refile: the author's revise refused, filing a new send instead"
    );
    return false;
  }
  // A `supersedes` naming this very row is answered: the row now carries the
  // corrected request (the MCP door must not say it was left failed).
  const slot = getOpenSupersedes();
  if (slot?.proposalId === input.proposalId) slot.replacedBy = input.proposalId;
  return true;
}

/**
 * Verdict of the messaging-send capability gate (W3b). Mirrors the four
 * `gateCapabilityExecution` outcomes, with `propose` carrying the created
 * proposal id so the caller can surface it.
 */
type MessagingGateResult =
  | { kind: "run" }
  | { kind: "dry-run" }
  | {
      kind: "deny";
      reason: string;
      enableProposal?: CapabilityEnableOffer;
    }
  | { kind: "propose"; proposalId: string };

/**
 * Gate an AGENT-initiated messaging send through `gateCapabilityExecution` — the
 * SAME gate `triggerProviderAction` uses for provider tools, so the messaging
 * door can no longer diverge from the governed provider door.
 *
 * Capability resolution: a messaging connector has no `tools` row (it is resolved
 * per-call from DB/vault/env), so the gate is keyed off a `messaging://<provider>`
 * pod-wide tool row WHEN one has been seeded; absent, we synthesize an unapproved,
 * owner-less `GateToolRow`. For an agent run with no active grant the gate routes
 * to `propose` either way (safe-by-default) — never an auto-run.
 *
 * Only reached for an AGENT or POD APP send that is NOT an already-approved
 * re-entry; the person's own send never calls this (it dispatches directly
 * upstream).
 */
async function gateMessagingSend(
  input: Omit<SendExternalMessageInput, "threadId"> & {
    threadId: string | null;
    provider?: string;
    sendChannel: SendChannel | null;
    /** Not reachable yet: filed with `data.held` (held-sends.ts). */
    held?: HeldSend | null;
  }
): Promise<MessagingGateResult> {
  const provider = input.provider ?? "unipile";
  const credentialRef = `messaging://${provider}`;

  // Resolve a seeded pod-wide messaging tool row (if any); else synthesize one.
  const [seeded] = await db
    .select({
      id: tools.id,
      approved: tools.approved,
      createdBy: tools.createdBy,
    })
    .from(tools)
    .where(
      and(eq(tools.credentialRef, credentialRef), isNull(tools.workspaceId))
    )
    .limit(1);

  // On a person's channel with no tool row there is nothing to enable and no
  // approval to read: the send ASKS the person, whatever the outer gate
  // answered. It never runs on its own from here. A bare thread send keeps the
  // refusal it had.
  const mustPropose = !!input.mustPropose || (!seeded && !!input.sendChannel);
  const capabilityId = seeded?.id ?? credentialRef;
  const toolRow = {
    id: capabilityId,
    approved: seeded?.approved ?? false,
    createdBy: seeded?.createdBy ?? null,
  };

  // The outer capability gate already said "the person reviews this" (an app
  // or an agent's intent send, an automation). Tighten-only: the gate still
  // runs here, so a person's "Never", a policy deny and a dry-run hold, and a
  // `run` it would have allowed becomes a review. The synthesized row (no
  // seeded `messaging://` tool) carries no approval concept on this path: the
  // outer gate already judged the approved builtin verb that asked.
  const gated = await gateCapabilityExecution({
    capabilityKind: "tool",
    capabilityId,
    tool: mustPropose && !seeded ? { ...toolRow, approved: null } : toolRow,
    actorUserId: input.agentUserId ?? input.userId,
    agentUserId: input.agentUserId ?? null,
    workspaceId: input.workspaceId ?? null,
    sessionId: input.sessionId ?? null,
    playbookId: input.playbookId ?? null,
    issuer: "messaging.external.send",
  });
  const decision: Awaited<ReturnType<typeof gateCapabilityExecution>> =
    mustPropose && gated.decision === "run"
      ? {
          decision: "propose",
          proposalType: "messaging.external.send",
          data: {},
          reasonCode: input.governanceReason ?? undefined,
        }
      : mustPropose &&
          gated.decision === "propose" &&
          !gated.reasonCode &&
          input.governanceReason
        ? { ...gated, reasonCode: input.governanceReason }
        : gated;

  if (decision.decision === "deny") {
    // A SEEDED messaging tool row can be enabled (agent → enable request); a
    // synthesized one has no row, so the refusal says there is nothing to enable.
    const refusal = await resolveNotEnabledRefusal({
      capability: {
        kind: "tool",
        id: capabilityId,
        name: `${provider} messaging`,
        approved: toolRow.approved,
      },
      installed: !!seeded,
      reason: decision.reason,
      userId: input.userId,
      workspaceId: input.workspaceId ?? null,
      agentUserId: input.agentUserId ?? null,
      sessionId: input.sessionId ?? null,
    });
    return {
      kind: "deny",
      reason: refusal.message,
      ...(refusal.enableProposal
        ? { enableProposal: refusal.enableProposal }
        : {}),
    };
  }
  if (decision.decision === "dry-run") {
    return { kind: "dry-run" };
  }
  if (decision.decision === "propose") {
    // Route to a reviewable proposal that, on approval, re-enters
    // `sendExternalMessage` via the `messaging.external.send` executor with
    // `alreadyApproved`. Proposals do NOT require a workspace — a null-workspace
    // proposal lands in the user's pod-wide review queue (workspace is an
    // optional lens, never a routing requirement).
    const proposalWorkspaceId = input.workspaceId ?? null;
    // A send on a person's channel: the proposal IS the proposed message in
    // that channel (founder decision 1) — `data.channelId` is what the
    // channel's proposed-messages door reads.
    const channel = input.sendChannel;
    const entityId = channel ? channelPersonId(channel) : null;
    const draftedBy: DraftedBy | null =
      input.agentUserId || getRequestGrant()?.clientId
        ? {
            agentUserId: input.agentUserId ?? null,
            appClientId: getRequestGrant()?.clientId ?? null,
          }
        : null;
    const accountId = channel
      ? input.accountId || (channelMeta(channel).accountId as string) || null
      : null;
    // ONE UNDECIDED SEND PER PERSON'S CHANNEL (`undecidedSendOn`): never a
    // second card for the same person, of which both could go out.
    const undecided = channel
      ? await undecidedSendOn({
          ownerUserId: input.userId,
          channelId: channel.id,
        })
      : null;
    if (
      undecided &&
      input.agentUserId &&
      undecided.agentUserId === input.agentUserId &&
      (await reviseOwnUndecidedSend({
        proposalId: undecided.id,
        ownerUserId: input.userId,
        authorAgentUserId: input.agentUserId,
        body: input.body,
        subject: input.subject ?? null,
      }))
    ) {
      return { kind: "propose", proposalId: undecided.id };
    }
    const proposal = await createPendingProposal({
      userId: input.userId,
      // ATTRIBUTION IS ADDITIVE (routers/capture.ts:2745). Without an explicit
      // `createdBy` this row falls through `?? input.agentUserId` and lands
      // `createdBy = <agent>`, which drops it out of every human-floored
      // consumer (the revert surface, prior-capture lookup). Stamp the human;
      // `agentUserId` below carries the agent half.
      createdBy: input.userId,
      workspaceId: proposalWorkspaceId,
      targetType: "messaging",
      targetId: channel?.id ?? input.threadId ?? "",
      proposalType: "messaging.external.send",
      data: {
        threadId: input.threadId,
        body: input.body,
        platform: provider,
        ...(channel
          ? {
              channelId: channel.id,
              entityId,
              provider,
              accountId,
              draftedBy,
              summary: `Send a ${humanizeToken(provider)} message to ${
                channel.title ?? "them"
              }`,
            }
          : // The account the caller named: the approval sends from that one.
            input.accountId
            ? { accountId: input.accountId }
            : {}),
        ...(input.intentRequest ? { intentRequest: input.intentRequest } : {}),
        ...(input.subject ? { subject: input.subject } : {}),
        ...(input.guidance ? { guidance: input.guidance } : {}),
        ...(input.delivery ? { delivery: input.delivery } : {}),
        ...(input.held ? { held: input.held } : {}),
        capabilityKind: "tool",
        capabilityId,
        workspaceId: proposalWorkspaceId,
        agentUserId: input.agentUserId ?? null,
        sessionId: input.sessionId ?? null,
        playbookId: input.playbookId ?? null,
      },
      agentUserId: input.agentUserId ?? undefined,
      sessionId: input.sessionId ?? null,
      ...(decision.decision === "propose" && decision.reasonCode
        ? { governanceReason: decision.reasonCode }
        : {}),
      notificationDescription: channel
        ? `Send a ${humanizeToken(provider)} message to ${channel.title ?? "them"}`
        : `Send message via ${provider}`,
    });
    if (undecided && channel) {
      // The new send replaces the one already there (another author's, or one
      // its revise refused): it ends withdrawn, pointing here.
      const ended = await endReplacedProposal(db, {
        replacedId: undecided.id,
        replacement: {
          id: proposal.id,
          proposalType: "messaging.external.send",
          targetType: "messaging",
          targetId: channel.id,
        },
        from: UNDECIDED_PROPOSAL_STATUSES,
      });
      await settleSupersededProposals(ended, input.userId);
    }
    return { kind: "propose", proposalId: proposal.id };
  }

  // decision === "run" → consume one grant use (the gate's lookup is
  // non-consuming), then dispatch. Mirrors triggerProviderAction's consume-on-run.
  // A seeded tool gives a real capabilityId to spend against; a synthesized
  // capabilityId would have routed to propose above (no grant), so a `run` verdict
  // for an agent here implies a seeded tool with an active grant.
  if (input.agentUserId) {
    const consumed = await resolveCapabilityGrant("tool", capabilityId, {
      agentUserId: input.agentUserId,
      workspaceId: input.workspaceId ?? null,
    });
    if (!consumed.ok) {
      return {
        kind: "deny",
        reason: `Capability grant could not be consumed (${consumed.code}).`,
      };
    }
  }
  return { kind: "run" };
}

// NOTE (W3b): `triggerConnectorAction` (the Nango named-action 3rd push path,
// `connector.triggerAction`) was RETIRED — it bypassed the capability gate and
// duplicated the agnostic provider door. Its real use is folded into
// `triggerProviderAction` below (Nango via the generic `proxyRequest`), which is
// the ONE governed external-action dispatcher.

// ── Agnostic provider tool execution (Nango proxy) ──────────────────────────
//
// ONE implementation, two doors (mirrors sendExternalMessage):
//   1. POST /connectors/tool-execute (human/AI-bridge, immediate REST)
//   2. proposals.ts `provider.action` executor (proposal-approved external action)
//
// Resolves the pod-wide `tools` row by credentialRef (`nango://<provider>`),
// resolves the user's connection via Nango, and forwards through the generic
// `connector.proxyRequest(...)` — no per-provider branches in either caller.

/**
 * Runtime 1-of-N connection selection (Wave 4). Picks which of a capability's
 * connections a call uses: `connectionId` = a specific connection (secrets row);
 * `contextObjectId` = the connection bound to that context object (`context_id`).
 * Optional everywhere — absent → existing (default/authBinding) behavior.
 */
export interface ConnectionSelector {
  connectionId?: string;
  contextObjectId?: string;
}

export interface TriggerProviderActionInput {
  /** The user whose connection to resolve (Nango end_user_id). */
  userId: string;
  /**
   * Provider reference — EITHER a credentialRef (`nango://gmail`,
   * `vault://secret-id`, `mcp://server`) OR a bare tool NAME / id. A bare name is
   * resolved server-side to the tool row's credentialRef (pod-wide + the acting
   * `workspaceId` when supplied).
   */
  provider: string;
  /**
   * Optional acting workspace. Only used to widen the tool-NAME lookup to a
   * workspace-scoped tool in addition to pod-wide rows. Ignored for credentialRef
   * lookups (those stay pod-wide, byte-identical to before).
   */
  workspaceId?: string;
  /** HTTP method for the downstream request. */
  method: string;
  /** Path after the proxy root (e.g. "/gmail/v1/messages/send"). */
  path: string;
  /** Optional request body for POST/PUT/PATCH. */
  body?: Record<string, unknown>;
  /** Optional hint to pick a specific account when multiple connections exist. */
  accountHint?: string;
  /**
   * Optional per-call proxy base-URL override (Nango `Base-Url-Override`). Lets a
   * single connection reach multiple API hosts — e.g. a `google` connection uses
   * gmail.googleapis.com for Gmail but the provider-default host for Calendar/Drive.
   */
  baseUrlOverride?: string;
  /**
   * Optional static custom request headers to merge into the outbound request
   * (e.g. Cal.com's `cal-api-version`). SECURITY: these are spread FIRST so the
   * handler's auth + structural headers (Nango Connection-Id / Provider-Config-Key
   * / Base-Url-Override, the vault auth header, Content-Type) always WIN — a custom
   * header can never override auth or smuggle a different connection.
   */
  headers?: Record<string, string>;
  /**
   * The AI-agent identity, when this provider call is agent-initiated. Threaded
   * to the capability-execution gate so an agent run (no owner-bypass) routes to
   * `propose` instead of auto. Absent → resolved by the safe-by-default rule
   * below (a non-owner `userId` is treated as a delegated agent → propose).
   */
  agentUserId?: string | null;
  /** Optional session/playbook context for the gate's proposal payload + audit. */
  sessionId?: string | null;
  playbookId?: string | null;
  /**
   * The run's SUBJECT entity id (the entity the work is "about" — e.g. a client).
   * Used ONLY to resolve a `per_entity`-bound tool's credential at execution. A
   * `static`/`per_user`/`per_agent` tool ignores it; absent when not in a
   * subject-bound run.
   */
  subjectId?: string | null;
  /**
   * Runtime 1-of-N connection selector (Wave 4). When present, the effective
   * credential is resolved from the chosen connection instead of the tool's
   * static/authBinding credential. A selector that matches nothing THROWS
   * (surfaced as a 400) — never a silent fallback. Absent → behavior unchanged.
   */
  connectionSelector?: ConnectionSelector | null;
  /**
   * The verb this call serves, by its skill name. For a tool with several ways
   * to connect (design 26e884d9), only the ways the verb accepts (its catalog
   * entry's `methods`) are picked. Absent: every way, unless `verbAct` names
   * the verb. A plain tool ignores it.
   */
  verb?: string | null;
  /**
   * The way to connect to use, by key: set by an approved `capability/run`
   * replay from the proposal (`data.authMethod`), so the approval acts with
   * the SAME identity that was reviewed. Not picked again: used, or refused
   * when it is no longer connected — never swapped for another way. A plain
   * tool ignores it.
   */
  authMethod?: string | null;
  /**
   * The keys an approved request was reviewed with (`reviewed-keys.ts`), set
   * only by an approval's replay: the call uses that key or is refused.
   */
  reviewedKeys?: ReviewedKeys | null;
  /**
   * Who the approved request was made as (`askers-account.ts`), set only by an
   * approval's replay; null when the request does not say. Another person's
   * personal connection never acts in its place.
   */
  askedAs?: Asker | null;
  /**
   * BYPASS CONTRACT (Wave 3a/3b): set ONLY by the `capability/run` proposal
   * executor (and the auto `run` decision re-entry), and by
   * `services/webhooks/connect-inbound-source.ts`: its approval executor
   * (`webhook/inbound_source.connect`, with `sourceProposalId`) hands the
   * source's URL and secret to the host through its adapter's verbs (Vercel:
   * env vars + redeploy; GitHub: an organization webhook + its ping), and its
   * filing preflight READS the host once the caller's own gate on each read
   * verb said run (`gateHostReads`), as `executeProviderVerb` sends a read
   * once its verb's gate ran. That module checks the tool's enable floor itself, since
   * this flag skips it, and pins the pod-wide tool by id. When `true`, the
   * capability-execution gate is SKIPPED and the dispatch runs directly, exactly
   * once — so an already-approved proposal never loops back into a new proposal.
   * No external/untrusted caller may supply it.
   */
  alreadyApproved?: boolean;
  /** Audit linkage to the proposal that authorized an `alreadyApproved` run. */
  sourceProposalId?: string;
  /**
   * ONE GOVERNED ACT. The code-skill verb THIS call runs inside, already decided
   * by the gate (an auto/grant `run` verdict, or a human approving its
   * proposal). A call to one of the verb's OWN required tools (`toolIds`, the
   * skill's `requires` edges) is part of that act: it is not gated a second
   * time, so an approved verb can never surface a second proposal for its own
   * provider calls. Scoped, never a blanket bypass:
   *   - only the tools the verb declares — any other tool is gated as usual;
   *   - only an APPROVED tool — the tool's enable floor still applies;
   *   - only this execution — the sandbox holds it in the run's closure.
   * Set ONLY by the post-gate skill runner (`runResolvedSkill` →
   * `runSkillInSandbox`); no request door forwards it.
   */
  verbAct?: { skillId: string; toolIds: readonly string[] };
  /**
   * A body that carries POD FILES (`provider-file-body.ts`): multipart with
   * file parts streamed from storage, or JSON with base64 slots. Instead of
   * `body`, never with it. Each file is a storage key the HOST resolved after
   * re-checking the file, so — like `verbAct` — no request door forwards this
   * field, and a call carrying it is never stored in a proposal (refused
   * instead). `vault://` tools only.
   */
  fileBody?: ProviderFileBody;
  /**
   * The only tools `fileBody` may be sent to: the run's verb's own required
   * tools, set by the sandbox bridge that resolved the files
   * (`PodFileHandles.toolIds`). A file body to any other tool is refused
   * before anything is read. Host-set, like `fileBody`.
   */
  fileToolIds?: readonly string[];
}

export interface TriggerProviderActionResult {
  success: boolean;
  /** HTTP-ish status to surface (the REST endpoint maps this to its response). */
  status: number;
  headers?: Record<string, string>;
  body?: unknown;
  /** Machine-readable error key for the REST endpoint (404 / 400 / 503). */
  errorCode?: "not_found" | "bad_request" | "unavailable";
  /** Human-readable error message. */
  error?: string;
  /**
   * An AGENT refused on a not-enabled tool: the enable request it filed (the
   * call did NOT run; `error` says so). Absent for humans and policy denies.
   */
  enableProposal?: CapabilityEnableOffer;
  /**
   * Set when the capability-execution gate routed this run to a reviewable
   * proposal instead of executing it (the ungoverned-door + propose-each ≡
   * governed-door mechanism). The call did NOT reach the provider; on approval
   * the `capability/run` executor re-enters this impl with `alreadyApproved`.
   */
  proposed?: boolean;
  /** The created `capability/run` proposal id when `proposed === true`. */
  proposalId?: string;
  /**
   * The correlationId stamped on this call's `{scheme}.action.completed` audit
   * event (see `recordExternalAction`) — pass to `diagnose(correlationId)` to
   * resolve the call. Set only on an actually-dispatched (non-gated) call.
   */
  correlationId?: string;
  /**
   * P1: machine-readable failure class, stamped alongside the human `error` on a
   * `success:false` result so the caller can derive a next action ("Reconnect
   * Google"). Absent on success / propose / dry-run.
   */
  errorClass?: FailureErrorClass;
  /**
   * P1: the provider/config-key the failed call targeted (from the tool's
   * `providerConfigKey` or the scheme-stripped credentialRef) — the action label's
   * subject. Absent on success.
   */
  providerRef?: string;
  /**
   * A `rate_limited` failure: when the provider said to try again (its
   * `Retry-After`, ISO). Absent when it named no time.
   */
  retryAt?: string;
  /**
   * A `provider_setup` failure: the link the provider named to turn the
   * missing thing on, kept only on the provider's own domain.
   */
  setupUrl?: string;
  /**
   * A typed refusal's own code, for a program to branch on: a `code-host://`
   * call refused before it reached GitHub carries the Control Plane's code
   * (`CODE_HOST_NOT_CONNECTED`, `GITHUB_MINT_DISABLED`,
   * `GITHUB_MINT_RATE_LIMITED`...) or the pod's (`CODE_HOST_*`). Absent
   * otherwise.
   */
  reasonCode?: string;
  /**
   * The connection (Nango connectionId) this call actually used. Set by the
   * nango handler so the dispatcher can mirror the call's auth outcome onto the
   * connection-health store (`secrets.connection_state` by `accountHint`): an
   * `errorClass:"auth"` failure increments toward `needs_reauth`, a success clears
   * it. Absent for non-connection schemes / when no connection was resolved.
   */
  connectionId?: string;
  /**
   * Not sent, and it waits rather than fails: a LinkedIn action its account
   * may not make today (its daily limit, or LinkedIn paused it), until
   * `held.until` (`linkedin-account-limits.ts`). The ONE signal an approval
   * holds on; a refusal without it (e.g. LinkedIn's 422 cannot_resend_yet)
   * fails with LinkedIn's own sentence.
   */
  held?: HeldSend;
  /**
   * The way to connect this call used (its key), for a tool with several
   * (design 26e884d9). Absent for a plain tool.
   */
  authMethod?: string;
  /**
   * Nothing ran because none of the ways to connect this verb accepts is
   * connected: the ways that would unlock it, most preferred first, so the
   * caller can offer "connect X with <way>". Absent otherwise.
   */
  connectWith?: WayToConnect[];
}

/** A resolved `tools` row, passed to each scheme handler. */
type ToolRow = typeof tools.$inferSelect;

/**
 * One handler per credentialRef scheme. The dispatcher parses `scheme://rest`,
 * looks up + kind-gates the tool row, then forwards to the matching handler.
 * Adding a new connector type = registering a new entry here, never editing the
 * callers or the dispatcher core.
 */
type SchemeHandler = (ctx: {
  input: TriggerProviderActionInput;
  tool: ToolRow;
}) => Promise<TriggerProviderActionResult>;

/** Kinds that may be executed for a given scheme (kind-gating per scheme). */
const SCHEME_ALLOWED_KINDS: Record<string, ReadonlyArray<string>> = {
  nango: ["provider", "external"],
  // An API-key tool is `kind:'api'` (or registered as `external`).
  vault: ["api", "provider", "external"],
  // `kind:'mcp'` is the natural kind for an `mcp://` tool; `provider`/`external`
  // are accepted too so a generic external-action tool can target an MCP server.
  mcp: ["mcp", "provider", "external"],
  "code-host": ["provider", "external"],
};

// Build the dispatch envelope from a Nango proxy result, HONORING the HTTP status.
// The Nango connector never throws on non-2xx (it returns {status, body}); if we
// blindly stamped success:true here, a provider 4xx/5xx (e.g. Google's 403
// "API not enabled") would be laundered into a fake success and then shaped to an
// empty result by applyResponseShape — the bug that silently made calendar_list /
// drive_* return {count:0} instead of surfacing the error. Mirror the vault://
// handler: success = status is 2xx, and carry the provider's error message so the
// caller's kind:"error" branch can report it.
function nangoProxyEnvelope(result: {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}) {
  const ok = result.status >= 200 && result.status < 300;
  if (ok) {
    return {
      success: true,
      status: result.status,
      headers: result.headers,
      body: result.body,
    };
  }
  return {
    success: false,
    status: result.status,
    headers: result.headers,
    body: result.body,
    errorCode: statusToErrorCode(result.status),
    error: extractProviderErrorMessage(result.status, result.body),
  };
}

// Map an upstream HTTP status onto the dispatch envelope's constrained errorCode.
// 408/429 are TRANSIENT (timeout / rate-limit) → "unavailable" so retry policies
// keying on errorCode retry them, not "bad_request" (which reads as permanent).
function statusToErrorCode(
  status: number
): "not_found" | "bad_request" | "unavailable" {
  if (status === 404) return "not_found";
  if (status === 408 || status === 429) return "unavailable";
  if (status >= 400 && status < 500) return "bad_request";
  return "unavailable";
}

// Pull a concise message from common provider error shapes:
//   Google → { error: { message } }; others → { error: string } | { message };
//   FastAPI / pydantic (fal.ai, most Python APIs) → { detail: string } |
//   { detail: [{ loc, msg, type }] }.
//
// WHY `detail`: fal answers a refused request with 422 and a pydantic `detail`
// list ("body.image_urls: field required (missing)", or a content-checker
// refusal on body.prompt). Without this branch the caller only ever saw
// "provider call failed (status 422)" and could not tell a bad parameter from
// a content filter (founder pod, fal_generate_image, 2026-10-27). Only `loc`,
// `msg` and `type` are read: pydantic v2 items also carry `input` (the value
// the caller sent), which is never echoed.
//
// The text is the FAR SIDE's, unbounded and able to quote the credential that
// produced it, so it is redacted and clamped here at the source
// (`redactForStorage`); the approval sink (`executors/shared.ts`) redacts again.
export function extractProviderErrorMessage(
  status: number,
  body: unknown
): string {
  const text = providerErrorText(body);
  return text
    ? redactForStorage(text, PROVIDER_ERROR_MAX)
    : `provider call failed (status ${status})`;
}

/** Bound on the provider-authored error text a caller is shown. */
const PROVIDER_ERROR_MAX = 400;

/** The `type` a provider's error body names (Unipile: `errors/<kind>`). */
function providerErrorType(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const t = (body as Record<string, unknown>).type;
  return typeof t === "string" && t ? t : null;
}

function providerErrorText(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const err = b.error;
  if (err && typeof err === "object") {
    const m = (err as Record<string, unknown>).message;
    if (typeof m === "string" && m) return m;
  }
  if (typeof err === "string" && err) return err;
  if (typeof b.message === "string" && b.message) return b.message;
  const detail = b.detail;
  if (typeof detail === "string" && detail) return detail;
  if (Array.isArray(detail)) {
    const parts = detail
      .slice(0, 3)
      .map((d) => {
        if (!d || typeof d !== "object") return null;
        const item = d as Record<string, unknown>;
        const msg = typeof item.msg === "string" ? item.msg : null;
        if (!msg) return null;
        const loc = Array.isArray(item.loc)
          ? item.loc
              .filter((x) => typeof x === "string" || typeof x === "number")
              .join(".")
          : "";
        const type = typeof item.type === "string" ? ` (${item.type})` : "";
        return `${loc ? `${loc}: ` : ""}${msg}${type}`;
      })
      .filter((x): x is string => x !== null);
    if (parts.length) {
      const more = detail.length > 3 ? ` (+${detail.length - 3} more)` : "";
      return parts.join("; ") + more;
    }
  }
  return null;
}

// ── nango:// handler (the connection broker — CP broker or this pod's key) ────
//
// Same providerConfigKey resolution, accountHint / default-account pick, proxy and
// result shape for both brokers; `resolveBroker` decides which one answers.
const brokerHandler: SchemeHandler = async ({ input, tool }) => {
  const { userId, method, path, body, accountHint, baseUrlOverride } = input;

  // Resolve provider config key from the tool row
  const toolConfig = (tool.config ?? {}) as Record<string, unknown>;
  const providerConfigKey =
    (toolConfig.providerConfigKey as string) ??
    tool.credentialRef!.replace(/^nango:\/\//, "");

  const call = await resolveNangoCall(
    userId,
    providerConfigKey,
    accountHint,
    tool
  );
  if (!call.ok) return call.result;
  const { broker, connection } = call;

  // SSRF guard — a caller/agent-supplied baseUrlOverride would otherwise redirect
  // this credentialed proxy call to an arbitrary host. Reuse the shared validator
  // (blocks loopback/private/metadata). Only validate when an override is present;
  // absent → Nango uses the provider's configured base URL.
  if (baseUrlOverride) {
    const checked = validateExternalUrl(baseUrlOverride);
    if (!checked.valid) {
      return {
        success: false,
        status: 400,
        errorCode: "bad_request",
        error: `Outbound baseUrlOverride rejected: ${checked.reason}`,
      };
    }
  }

  const result = await broker.proxyRequest({
    userId,
    connectionId: connection.connectionId,
    providerConfigKey,
    method,
    path,
    body,
    baseUrlOverride,
    headers: input.headers,
  });

  // Carry the connection used so the dispatcher can mirror this call's auth
  // outcome onto the connection-health store (needs_reauth on a dead token).
  return {
    ...nangoProxyEnvelope(result),
    connectionId: connection.connectionId,
  };
};

/**
 * Config-driven auth injection for vault:// tools. `tool.config` may carry:
 *   - `baseUrl`: string  — outbound base URL (required when `path` is not absolute)
 *   - `auth`: { in: 'header' | 'query', name: string, prefix?: string }
 *       default → { in: 'header', name: 'Authorization', prefix: 'Bearer ' }
 *   - `field`: string    — optional sub-field to pull out of a structured secret
 * Templates author `config` so a new API-key provider needs no code change.
 */
interface VaultAuthConfig {
  in: "header" | "query";
  name: string;
  prefix: string;
}

function resolveVaultAuthConfig(raw: unknown): VaultAuthConfig {
  const cfg = (raw ?? {}) as Record<string, unknown>;
  const where = cfg.in === "query" ? "query" : "header";
  const name =
    typeof cfg.name === "string" && cfg.name.length > 0
      ? cfg.name
      : "Authorization";
  const prefix =
    typeof cfg.prefix === "string"
      ? cfg.prefix
      : where === "header" && name.toLowerCase() === "authorization"
        ? "Bearer "
        : "";
  return { in: where, name, prefix };
}

// ── vault:// handler (API-key / non-Nango tools — direct guarded HTTP) ────────
//
// (a) resolve the credential via grant-gated resolveVaultSecret;
// (b) build the outbound call from `config.baseUrl` + `path` + `method`/`body`,
//     injecting the secret per `config.auth` (header or query, configurable);
// (c) fetch behind the shared validateExternalUrl SSRF guard (blocks loopback /
//     private / link-local / cloud-metadata) and return the SAME structured
//     shape the nango branch returns. The secret is NEVER logged.
/**
 * THE policy for using a direct vault secret on a caller's behalf. Extracted
 * UNCHANGED from `vaultHandler` so every consumer of a server-side credential —
 * the vault:// tool handler and an MCP server's auth header — applies the same
 * rule instead of each writing its own. (`mcpHandler`'s env injection predates
 * this and still grant-gates every caller with no owner/pod-wide bypass; left as
 * is, flagged, not silently changed.)
 *
 *  - SEC#1: the owner bypass keys off the EFFECTIVE actor. An agent running under
 *    the owner's hub identity is still grant-gated; only a genuine human-owner
 *    run (no agentUserId) bypasses the grant.
 *  - POD-WIDE bypass (0211): a pod-wide secret is a SHARED key any member may use
 *    without a per-user vault grant. This removes ONLY the vault-GRANT
 *    requirement; the RUN stays governed by `gateCapabilityExecution`.
 *  - OWN-CAPABILITY bypass (founder, 2026-10-28): `boundToCallingCapability` =
 *    the caller established that this key is the owner's connection OF the
 *    capability whose tool is being dispatched, and that the dispatch already
 *    passed that capability's gate. Approving the capability is the consent; a
 *    second vault grant for the same act guards nothing (the key is injected
 *    server-side into a fixed host and never reaches the agent). Reading the
 *    VALUE (the vault's redeem door) and any other use stay grant-gated.
 *  - Otherwise: grant-gated, redeemed by the effective actor (never the owner we
 *    decrypt under), atomic consume-after-decrypt inside the resolver.
 */
export async function resolveDirectVaultCredential(args: {
  vaultId: string;
  secretRow: { userId: string; isPodWide: boolean | null };
  field?: string;
  userId: string;
  agentUserId?: string | null;
  workspaceId?: string | null;
  /** See OWN-CAPABILITY above. Only `vaultHandler` sets it, after checking it. */
  boundToCallingCapability?: boolean;
  /** See `resolveVaultSecret`: the key is nobody's own here. */
  shared?: boolean;
}): Promise<
  | { ok: true; secret: string }
  | { ok: false; result: TriggerProviderActionResult }
> {
  const { vaultId, secretRow, field, userId } = args;
  const ownerUserId = secretRow.userId;
  const effectiveActor = args.agentUserId ?? userId;
  const callerIsOwner = ownerUserId === effectiveActor && !args.agentUserId;
  const podWideBypass = secretRow.isPodWide === true;
  const ungated =
    callerIsOwner || podWideBypass || args.boundToCallingCapability === true;

  let secret: string | null;
  try {
    secret = await resolveVaultSecret(
      vaultId,
      ownerUserId,
      field,
      ungated && !args.shared
        ? undefined
        : {
            ...(ungated
              ? {}
              : {
                  requireGrant: true,
                  redeemer: {
                    agentUserId: effectiveActor,
                    workspaceId: args.workspaceId ?? null,
                  },
                }),
            ...(args.shared ? { shared: true } : {}),
          }
    );
  } catch (err) {
    if (err instanceof AccountOfAnotherError) {
      return { ok: false, result: accountOfAnotherResult() };
    }
    return {
      ok: false,
      result: {
        success: false,
        status: 403,
        errorCode: "bad_request",
        error: `Vault grant check failed: ${err instanceof Error ? err.message : String(err)}`,
      },
    };
  }
  if (!secret) {
    return {
      ok: false,
      result: {
        success: false,
        status: 404,
        errorCode: "not_found",
        error: `Vault secret "${vaultId}" could not be resolved (missing, deleted, or not server-resolvable).`,
      },
    };
  }
  return { ok: true, secret };
}

/**
 * Build an MCP server's auth header from its `auth` config (0257), under the
 * same vault policy as a vault:// tool. The secret goes only into the IS
 * transport's request headers — never into a tool result, log, or prompt.
 *
 * A provider-integration secret (OAuth/Nango) is refused: it is not a static key
 * and has no header form. Returns an error rather than a missing header, so a
 * misconfigured server fails with a reason instead of an anonymous 401.
 */
export async function resolveMcpServerAuthHeader(
  auth: { credentialRef: string; header: string; prefix?: string },
  actor: {
    userId: string;
    agentUserId?: string | null;
    workspaceId?: string | null;
  },
  /**
   * Where the server is placed (a space, or `null` for the pod). Its key was
   * given to that place when the key's owner manages it.
   */
  serverWorkspaceId?: string | null
): Promise<
  { ok: true; headers: Record<string, string> } | { ok: false; error: string }
> {
  const vaultId = auth.credentialRef.replace(/^vault:\/\//, "");
  const secretRow = await db.query.secrets.findFirst({
    where: eq(secrets.id, vaultId),
    columns: { userId: true, isPodWide: true, providerIntegrationId: true },
  });
  if (!secretRow) {
    return { ok: false, error: `MCP auth secret "${vaultId}" not found.` };
  }
  if (secretRow.providerIntegrationId) {
    return {
      ok: false,
      error: `MCP auth secret "${vaultId}" is a provider-integration credential, not a static key.`,
    };
  }
  const resolved = await resolveDirectVaultCredential({
    vaultId,
    secretRow,
    userId: actor.userId,
    agentUserId: actor.agentUserId,
    workspaceId: actor.workspaceId,
    ...(serverWorkspaceId !== undefined &&
    isPlacedForRequest(serverWorkspaceId) &&
    (await canManageMcpServer(secretRow.userId, serverWorkspaceId))
      ? { shared: true }
      : {}),
  });
  if (!resolved.ok) {
    return {
      ok: false,
      error: resolved.result.success
        ? "unknown"
        : String(resolved.result.error),
    };
  }
  return {
    ok: true,
    headers: { [auth.header]: `${auth.prefix ?? ""}${resolved.secret}` },
  };
}

/**
 * The key is `userId`'s connection of the capability `toolId` is a member of
 * (secrets.capabilityId = the tool's member_of capability, 0161). Read from the
 * rows, never from the caller.
 */
async function isOwnCapabilityKey(
  secretRow: { userId: string; capabilityId: string | null },
  toolId: string,
  userId: string,
  /** The caller's open transaction, when it reads inside one. */
  reader: Pick<typeof db, "select"> = db
): Promise<boolean> {
  if (!secretRow.capabilityId || secretRow.userId !== userId) return false;
  const [capEdge] = await reader
    .select({ capabilityId: links.toId })
    .from(links)
    .where(
      and(
        eq(links.fromType, "tool"),
        eq(links.fromId, toolId),
        eq(links.linkType, "member_of"),
        eq(links.toType, "capability")
      )
    )
    .limit(1);
  return capEdge?.capabilityId === secretRow.capabilityId;
}

/**
 * Is a row placed here (a space, or pod-wide) there for this request:
 * the approved request being applied, or the one read before it runs
 * ({@link providerCallUsesSharedKey})?
 */
function isPlacedForRequest(
  placedIn: string | null,
  request: { workspaceId: string | null } | undefined = getApprovedRequest()
): boolean {
  return !!request && (placedIn === null || placedIn === request.workspaceId);
}

/**
 * Is this the key of a tool PLACED in the space of the approved request being
 * applied, or for the whole pod? Whoever put it there gave it to them: the
 * tool's own static key, set by the key's owner (they made the tool, or the
 * key is their connection of the tool's capability). The tool must be on: a
 * change of its key or address turns it off until it is reviewed. Never a key
 * picked for the call, nor one resolved per person.
 */
async function isKeyOfPlacedTool(
  secretRow: { userId: string; capabilityId: string | null },
  vaultId: string,
  tool: ToolRow,
  input: Pick<TriggerProviderActionInput, "connectionSelector">,
  request: { workspaceId: string | null } | undefined = getApprovedRequest(),
  /** The caller's open transaction, when it reads inside one. */
  reader: Pick<typeof db, "select"> = db
): Promise<boolean> {
  if (!isPlacedForRequest(tool.workspaceId, request)) return false;
  if (
    !usesToolCredential(tool.authBinding) ||
    tool.credentialRef !== `vault://${vaultId}` ||
    input.connectionSelector?.connectionId ||
    input.connectionSelector?.contextObjectId
  )
    return false;
  // A way to connect is governed by its tool.
  const governing = tool.methodOf
    ? (
        await reader
          .select({ approved: tools.approved })
          .from(tools)
          .where(eq(tools.id, tool.methodOf))
          .limit(1)
      )[0]
    : tool;
  if (!governing?.approved) return false;
  return (
    tool.createdBy === secretRow.userId ||
    (await isOwnCapabilityKey(
      secretRow,
      tool.methodOf ?? tool.id,
      secretRow.userId,
      reader
    ))
  );
}

/**
 * Does the key a provider call would use serve requests of `request`'s space
 * by being SHARED ON PURPOSE: a pod-wide key, a key granted to that space, or
 * the key of a tool its owner placed for that space or pod-wide? The
 * checks an approved request's run asks (`isKeyOfPlacedTool` here, the grant
 * and pod-wide arms of `resolveVaultSecret`), asked of a request before it
 * runs, so whose it is follows the same rule (`run-account.ts`). A grant to a
 * person is not sharing: the key stays theirs to use. A broker connection, a
 * code host's token, a way to connect picked per person, a call on a
 * messaging provider's host (the account is the personal part), a connection
 * the call picks, and anything that cannot be read: `false`, somebody's own.
 */
export async function providerCallUsesSharedKey(
  call: {
    provider: string;
    method?: string;
    path?: string;
    body?: unknown;
    connectionSelector?: ConnectionSelector | null;
    /** Where the dispatch looks the tool up (the call's own, else the request's). */
    toolSpaceId: string | null;
  },
  request: { workspaceId: string | null },
  /**
   * The caller's open transaction, when it reads inside one (the filing door,
   * a revision): the tool, its ways to connect, the key, its placement and
   * its grant are all read through it.
   */
  reader: Pick<typeof db, "select" | "execute"> = db
): Promise<boolean> {
  const found = await findProviderTool(call.provider, call.toolSpaceId, reader);
  if (!found.ok) return false;
  const { tool, credentialRef } = found;
  if (!credentialRef.startsWith("vault://")) return false;
  // A way to connect picked for the call is the caller's pick; a way's own
  // row, named by the call, is judged like a tool (governed by its anchor).
  const ways = await waysToConnectOf(tool, credentialRef, reader);
  if (ways && !ways.pinnedByRow) return false;
  const vaultId = credentialRef.slice("vault://".length);
  const toolConfig = (tool.config ?? {}) as Record<string, unknown>;
  const target = composeVaultUrl(
    typeof toolConfig.baseUrl === "string" ? toolConfig.baseUrl : undefined,
    call.path ?? "/"
  );
  if (!target.ok) return false;
  const onProviderHost =
    deriveMessagingAccountScope({
      method: call.method ?? "GET",
      url: target.url,
      query: target.url.searchParams,
      body: call.body,
    }).kind !== "not_provider";
  if (onProviderHost) return false;
  const [secretRow] = await reader
    .select({
      userId: secrets.userId,
      providerIntegrationId: secrets.providerIntegrationId,
      isPodWide: secrets.isPodWide,
      capabilityId: secrets.capabilityId,
    })
    .from(secrets)
    .where(eq(secrets.id, vaultId))
    .limit(1);
  if (!secretRow || secretRow.providerIntegrationId) return false;
  if (secretRow.isPodWide) return true;
  if (
    await isKeyOfPlacedTool(secretRow, vaultId, tool, call, request, reader)
  ) {
    return true;
  }
  return (
    (await activeGrantOfSecret(
      vaultId,
      {
        workspaceId: request.workspaceId,
        personId: null,
        agentUserId: null,
      },
      reader
    )) !== null
  );
}

const vaultHandler: SchemeHandler = async ({ input, tool }) => {
  const { userId, provider, method, path, accountHint } = input;
  let body = input.body;
  void accountHint; // used below in connection-selection
  const vaultId = provider.replace(/^vault:\/\//, "");
  const toolConfig = (tool.config ?? {}) as Record<string, unknown>;
  const field =
    typeof toolConfig.field === "string" ? toolConfig.field : undefined;

  // Account ownership: a call that acts on a messaging-provider account is
  // checked against the caller's own accounts before anything is resolved or
  // sent. It is decided on the URL the request really goes to (composed from
  // the tool's host and the path), not on how the tool was configured. A URL
  // that cannot be composed is refused here; a session sign-in tool composes
  // its own URL once signed in, and is checked there.
  const guardTarget = composeVaultUrl(
    typeof toolConfig.baseUrl === "string" ? toolConfig.baseUrl : undefined,
    path
  );
  if (!guardTarget.ok && !isSessionAuth(toolConfig.auth)) {
    return guardTarget.result;
  }
  const accountScope = guardTarget.ok
    ? await guardMessagingAccount(userId, method, guardTarget.url, input)
    : undefined;
  if (accountScope?.kind === "refuse") return notYourAccountResult();
  // The provider's host: the account is the personal part, not the key.
  const onProviderHost =
    accountScope !== undefined && accountScope.kind !== "not_provider";
  if (onProviderHost && refusesAccountOf(userId)) {
    return accountOfAnotherResult();
  }

  // The hosted sign-in link: the account it connects belongs to the person
  // who asked for it, so the pod puts that person's signed state on it and
  // refuses any other.
  if (
    guardTarget.ok &&
    isHostedAuthLinkCall(method, guardTarget.url) &&
    !isSessionAuth(toolConfig.auth)
  ) {
    const stated = input.fileBody
      ? ({ ok: false } as const)
      : withClaimState(userId, body);
    if (!stated.ok) return notYourAccountResult();
    body = stated.body;
  }

  // Look up the secret row FIRST: its owner and pod-wide flag drive the vault
  // policy below, and a provider-integration row is refused.
  const secretRow = await db.query.secrets.findFirst({
    where: eq(secrets.id, vaultId),
    columns: {
      userId: true,
      providerIntegrationId: true,
      accountHint: true,
      isPodWide: true,
      capabilityId: true,
    },
  });
  if (!secretRow) {
    return {
      success: false,
      status: 404,
      errorCode: "not_found",
      error: `Vault secret "${vaultId}" could not be resolved (missing or deleted).`,
    };
  }

  // A provider-integration secret holds no static key. Nothing writes these any
  // more (provider connections are `nango://` tools brokered by `brokerHandler`),
  // so one is refused rather than injected as an empty credential.
  if (secretRow.providerIntegrationId) {
    return {
      success: false,
      status: 400,
      errorCode: "bad_request",
      error: `Vault secret "${vaultId}" is a provider-integration credential, which is no longer supported. Reconnect the account through its connector.`,
    };
  }

  // (a) Resolve the credential under the ONE vault policy (see
  //     resolveDirectVaultCredential): owner / pod-wide / own capability →
  //     ungated; delegated → grant-gated with the effective actor as redeemer.
  //     Every call reaching a handler already passed the capability gate in
  //     triggerProviderAction; the key counts as that capability's own when it is
  //     the run's person's connection of the capability this tool belongs to.
  const resolved = await resolveDirectVaultCredential({
    vaultId,
    secretRow,
    field,
    userId,
    agentUserId: input.agentUserId,
    workspaceId: input.workspaceId,
    // A way to connect has no capability link of its own: its anchor does, and
    // the anchor is what the gate approved.
    boundToCallingCapability: await isOwnCapabilityKey(
      secretRow,
      tool.methodOf ?? tool.id,
      userId
    ),
    ...(onProviderHost ||
    (await isKeyOfPlacedTool(secretRow, vaultId, tool, input))
      ? { shared: true }
      : {}),
  });
  if (!resolved.ok) return resolved.result;
  const secret = resolved.secret;

  // Opt-in "sign in, then call" mode (`config.auth.type: "session"`). A tool
  // without that `type` never enters this branch, so every legacy static-key
  // tool below runs byte-identically (pinned by session-auth.vault.test.ts).
  if (isSessionAuth(toolConfig.auth)) {
    return sessionAuthCall({ vaultId, secret, toolConfig, input });
  }

  // (b) Build the outbound URL. SECURITY: when `config.baseUrl` is configured
  //     the destination host is FIXED at proposal-time — a call-time absolute
  //     `path` must NEVER override it (that would let a caller redirect a
  //     credentialed request to an arbitrary host = SSRF / credential-exfil).
  //     An absolute path is only honoured when NO baseUrl is set, and it still
  //     passes through validateExternalUrl below.
  const baseUrl =
    typeof toolConfig.baseUrl === "string" ? toolConfig.baseUrl : undefined;
  const target = composeVaultUrl(baseUrl, path);
  if (!target.ok) return target.result;
  const url = target.url;

  const auth = resolveVaultAuthConfig(toolConfig.auth);
  // SECURITY: spread caller-supplied custom headers FIRST so the fixed
  // Content-Type and the auth header set below always WIN — a custom header can
  // never override auth or the structural Content-Type.
  const headers: Record<string, string> = { ...(input.headers ?? {}) };
  let fileBody: EncodedFileBody | undefined;
  if (input.fileBody) {
    const encoded = await encodeFileBodyOrRefuse(input.fileBody);
    if (!encoded.ok) return encoded.result;
    fileBody = encoded.body;
    headers["Content-Type"] = fileBody.contentType;
  }
  const encodedBody =
    fileBody || body === undefined
      ? undefined
      : encodeVaultBody(toolConfig, body);
  if (encodedBody) headers["Content-Type"] = encodedBody.contentType;

  // Inject the secret per config — header or query. Never logged.
  if (auth.in === "query") {
    url.searchParams.set(auth.name, `${auth.prefix}${secret}`);
  } else {
    headers[auth.name] = `${auth.prefix}${secret}`;
  }

  const sent = await sendVaultRequest(
    url,
    {
      method: method.toUpperCase(),
      headers,
      body: fileBody ? fileBody.body : encodedBody?.payload,
    },
    target.allowedPorts,
    fileBody
  );
  if (accountScope?.kind === "list" && sent.result.success) {
    const filtered = filterUnipileAccountList(
      sent.result.body,
      await ownedMessagingAccountIds(userId)
    );
    if (!filtered.ok) return notYourAccountResult();
    return { ...sent.result, body: filtered.body };
  }
  return sent.result;
};

/**
 * The body a call will carry, as the account check reads it: the fields of a
 * file body (JSON or multipart) when there is one, else the plain body.
 */
function accountGuardBody(input: {
  body?: unknown;
  fileBody?: ProviderFileBody;
}): unknown {
  const file = input.fileBody;
  if (!file) return input.body;
  // A file part (or a slot a file fills) named like an account is not a plain
  // id: it is marked so the check refuses it.
  const marks = (names: ReadonlyArray<string | number>) =>
    Object.fromEntries(
      names.filter((n) => typeof n === "string").map((n) => [n, { file: true }])
    );
  return file.encoding === "json-base64"
    ? { ...file.json, ...marks(file.files.flatMap((f) => f.path)) }
    : { ...(file.fields ?? {}), ...marks(file.files.map((f) => f.field)) };
}

/** Derive the account scope of one outgoing call and check the caller owns it. */
function guardMessagingAccount(
  userId: string,
  method: string,
  url: URL,
  input: { body?: unknown; fileBody?: ProviderFileBody }
) {
  return checkMessagingAccountScope(
    userId,
    deriveMessagingAccountScope({
      method,
      url,
      query: url.searchParams,
      body: accountGuardBody(input),
    })
  );
}

/** An approved request may not use this person's own account. */
function accountOfAnotherResult(): TriggerProviderActionResult {
  return {
    success: false,
    status: 403,
    errorCode: "bad_request",
    errorClass: "permission",
    error: accountRefusalMessage(),
  };
}

/**
 * May this run NOT use `personId`'s account (`refusesAccountOf`)? A run that
 * names the request it applies, outside that request's context, may use
 * nobody's.
 */
function requestMayNotUse(
  personId: string,
  requestId: string | null | undefined
): boolean {
  return (!!requestId && !getApprovedRequest()) || refusesAccountOf(personId);
}

function notYourAccountResult(): TriggerProviderActionResult {
  return {
    success: false,
    status: 404,
    errorCode: "not_found",
    error: NOT_YOUR_ACCOUNT_MESSAGE,
  };
}

/**
 * The wire form of a vault:// tool's JSON-object body. JSON by default; a tool
 * whose API takes form bodies declares `config.bodyEncoding: "form"` (Stripe v1:
 * "accepts form-encoded request bodies"), and every body it sends is then
 * `application/x-www-form-urlencoded` with bracket nesting (`form-encode.ts`).
 * The encoding belongs to the TOOL (the API), not to a verb: a direct call and
 * the replay of an approved proposal read the same tool row, so both send the
 * same bytes. Any other value is JSON, as before.
 */
function encodeVaultBody(
  toolConfig: Record<string, unknown>,
  body: unknown
): { contentType: string; payload: string } {
  if (
    toolConfig.bodyEncoding === "form" &&
    body !== null &&
    typeof body === "object" &&
    !Array.isArray(body)
  ) {
    return {
      contentType: "application/x-www-form-urlencoded",
      payload: encodeFormBody(body as Record<string, unknown>),
    };
  }
  return { contentType: "application/json", payload: JSON.stringify(body) };
}

/**
 * Encode a file body, turning its typed refusal (file gone, over a cap, a bad
 * shape, storage failing) into the dispatch result. Nothing was sent.
 */
async function encodeFileBodyOrRefuse(
  fileBody: ProviderFileBody
): Promise<
  | { ok: true; body: EncodedFileBody }
  | { ok: false; result: TriggerProviderActionResult }
> {
  try {
    return { ok: true, body: await encodeProviderFileBody(fileBody) };
  } catch (err) {
    if (err instanceof ProviderFileBodyError) {
      return { ok: false, result: fileBodyFailureResult(err) };
    }
    throw err;
  }
}

function fileBodyFailureResult(
  err: ProviderFileBodyError
): TriggerProviderActionResult {
  return {
    success: false,
    status: err.status,
    errorCode:
      err.code === "file_not_found"
        ? "not_found"
        : err.code === "file_unreadable"
          ? "unavailable"
          : "bad_request",
    error: err.message,
  };
}

/**
 * Compose a vault tool's outbound URL and pass it through the SSRF guard.
 * SECURITY: when a `baseUrl` is set the host is FIXED — a leading scheme+host in
 * `path` is stripped so a call-time path can never smuggle another host. An
 * absolute `path` is honoured only when no baseUrl is set.
 */
function composeVaultUrl(
  baseUrl: string | undefined,
  path: string
):
  | {
      ok: true;
      url: URL;
      allowedPorts: ValidateExternalUrlOptions["allowedPorts"];
    }
  | { ok: false; result: TriggerProviderActionResult } {
  let rawUrl: string;
  if (baseUrl) {
    // baseUrl wins: always compose host + path, ignoring any absolute scheme in
    // `path`. Strip a leading scheme+host from `path` so it can't smuggle a host.
    const relPath = path.replace(/^https?:\/\/[^/]+/i, "");
    rawUrl = `${baseUrl.replace(/\/$/, "")}/${relPath.replace(/^\//, "")}`;
  } else if (/^https?:\/\//i.test(path)) {
    rawUrl = path;
  } else {
    return {
      ok: false,
      result: {
        success: false,
        status: 400,
        errorCode: "bad_request",
        error:
          'vault:// tool requires either an absolute path or `config.baseUrl`. Set tool.config.baseUrl (e.g. "https://api.example.com").',
      },
    };
  }

  // (c) SSRF guard — reuse the shared validator (blocks loopback/private/metadata).
  // A configured baseUrl was approved with the tool (or came from the approved
  // sign-in endpoint), port included; a call-time absolute path may name only a
  // web port.
  const allowedPorts: ValidateExternalUrlOptions["allowedPorts"] = baseUrl
    ? "any"
    : undefined;
  const checked = validateExternalUrl(rawUrl, { allowedPorts });
  if (!checked.valid) {
    return {
      ok: false,
      result: {
        success: false,
        status: 400,
        errorCode: "bad_request",
        error: `Outbound URL rejected: ${checked.reason}`,
      },
    };
  }
  return { ok: true, url: checked.url, allowedPorts };
}

/**
 * Send one vault-tool request and map the response onto the shared result
 * shape. `parsed` is returned beside the envelope so the session mode can read
 * the provider's error code without re-parsing.
 */
async function sendVaultRequest(
  url: URL,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string | AsyncIterable<Uint8Array>;
  },
  allowedPorts: ValidateExternalUrlOptions["allowedPorts"],
  fileBody?: EncodedFileBody
): Promise<{ result: TriggerProviderActionResult; parsed?: unknown }> {
  let res: Response;
  try {
    // The pinned door: resolves the host, refuses a private answer, connects
    // to the vetted address. A streamed body (multipart file parts) is sent
    // chunked; a redirect is refused (maxRedirects 0: the headers carry the
    // credential).
    res = await safePublicFetch(url.toString(), init, 0, { allowedPorts });
  } catch (err) {
    // A streamed file part that failed (gone, over its cap) aborted the
    // request: report the file, not "the provider was unreachable".
    const failed = fileBody?.failure();
    if (failed) return { result: fileBodyFailureResult(failed) };
    return {
      result: {
        success: false,
        status: 502,
        errorCode: "unavailable",
        error: `Outbound request failed: ${err instanceof Error ? err.message : String(err)}`,
      },
    };
  }

  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Keep as text if not JSON.
  }
  const respHeaders: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    respHeaders[k] = v;
  });

  if (res.ok) {
    return {
      parsed,
      result: {
        success: true,
        status: res.status,
        headers: respHeaders,
        body: parsed,
      },
    };
  }
  // Mirror nangoProxyEnvelope: a non-2xx must carry `errorCode` + a human
  // `error` message, not just `success: false` — otherwise the message the
  // provider actually sent back (e.g. Apify's "Invalid API token") is stuck
  // in `.body` and every caller up the chain (executeSingleCall's `message`
  // fallback, the CLI's `runResult.error ?? "Unknown error"`) has nothing to
  // show but "Unknown error".
  return {
    parsed,
    result: {
      success: false,
      status: res.status,
      headers: respHeaders,
      body: parsed,
      errorCode: statusToErrorCode(res.status),
      error: extractProviderErrorMessage(res.status, parsed),
    },
  };
}

/**
 * The `config.auth.type: "session"` call (see `session-auth.ts`): sign in with
 * the vaulted `<id>:<secret>` (cached per credential), send the call with the
 * returned token — to the per-account base URL when the config names one — and,
 * when the provider says the token is dead, sign in again and retry ONCE.
 *
 * The destination host is fixed by the TOOL CONFIG (its `baseUrl`) or by the
 * provider's own sign-in response (`baseUrlFrom`) — never by the caller's
 * `path`, whose scheme+host is stripped exactly as in the legacy branch.
 */
async function sessionAuthCall(args: {
  vaultId: string;
  secret: string;
  toolConfig: Record<string, unknown>;
  input: TriggerProviderActionInput;
}): Promise<TriggerProviderActionResult> {
  const { vaultId, secret, toolConfig, input } = args;
  const parsedConfig = parseSessionAuthConfig(toolConfig.auth);
  if (!parsedConfig.ok) {
    return {
      success: false,
      status: 400,
      errorCode: "bad_request",
      error: parsedConfig.error,
    };
  }
  const config = parsedConfig.config;
  const key = sessionCacheKey(vaultId, secret, config);

  const attempt = async (): Promise<
    | { done: true; result: TriggerProviderActionResult }
    | {
        done: false;
        token: string;
        result: TriggerProviderActionResult;
        parsed?: unknown;
      }
  > => {
    const s = await getSession(key, config, secret);
    if (!s.ok) {
      return {
        done: true,
        result: {
          success: false,
          status: s.status,
          errorCode: statusToErrorCode(s.status),
          error: s.error,
        },
      };
    }
    const session = s.session;
    const baseUrl =
      session.baseUrl ??
      (typeof toolConfig.baseUrl === "string" ? toolConfig.baseUrl : undefined);
    const target = composeVaultUrl(baseUrl, input.path);
    if (!target.ok) return { done: true, result: target.result };
    // The URL a signed-in call goes to is only known now: the same account
    // check, on it. A list answer is not filtered on this path, so it is refused.
    const accountScope = await guardMessagingAccount(
      input.userId,
      input.method,
      target.url,
      input
    );
    if (accountScope.kind === "refuse" || accountScope.kind === "list") {
      return { done: true, result: notYourAccountResult() };
    }
    if (
      accountScope.kind !== "not_provider" &&
      refusesAccountOf(input.userId)
    ) {
      return { done: true, result: accountOfAnotherResult() };
    }

    // Custom headers FIRST so the token header and Content-Type always win.
    const headers: Record<string, string> = { ...(input.headers ?? {}) };
    // Session-derived fields (e.g. B2's accountId) fill ONLY the slots the
    // request body declares (key present, any value) and OVERRIDE that value —
    // they describe the credential. An operation that does not take the field
    // never receives it (B2 rejects unknown fields).
    const fillSessionSlots = (
      declared: Record<string, unknown>
    ): Record<string, unknown> => {
      const fill = Object.fromEntries(
        Object.entries(session.bodyValues).filter(([k]) => k in declared)
      );
      return Object.keys(fill).length > 0 ? { ...declared, ...fill } : declared;
    };
    let body = input.body;
    // Built per attempt: a streamed body cannot be sent twice.
    let fileBody: EncodedFileBody | undefined;
    if (input.fileBody) {
      const encoded = await encodeFileBodyOrRefuse(
        input.fileBody.encoding === "json-base64"
          ? { ...input.fileBody, json: fillSessionSlots(input.fileBody.json) }
          : input.fileBody
      );
      if (!encoded.ok) return { done: true, result: encoded.result };
      fileBody = encoded.body;
      headers["Content-Type"] = fileBody.contentType;
    } else if (body !== undefined) {
      if (typeof body === "object" && body !== null && !Array.isArray(body)) {
        body = fillSessionSlots(body as Record<string, unknown>);
      }
    }
    const encodedBody =
      fileBody || body === undefined
        ? undefined
        : encodeVaultBody(toolConfig, body);
    if (encodedBody) headers["Content-Type"] = encodedBody.contentType;
    headers[config.token.header] = `${config.token.prefix}${session.token}`;

    const sent = await sendVaultRequest(
      target.url,
      {
        method: input.method.toUpperCase(),
        headers,
        body: fileBody ? fileBody.body : encodedBody?.payload,
      },
      target.allowedPorts,
      fileBody
    );
    return {
      done: false,
      token: session.token,
      result: sent.result,
      parsed: sent.parsed,
    };
  };

  const first = await attempt();
  if (first.done || first.result.success) return first.result;
  if (!shouldReauth(config, first.result.status ?? 0, first.parsed)) {
    return first.result;
  }
  // The token is dead (expired / revoked): forget it, sign in again, retry ONCE.
  // A second failure is surfaced as-is — never a loop.
  invalidateSession(key, first.token);
  const second = await attempt();
  return second.result;
}

// ── MCP env hardening (defense-in-depth, mirrors the IS-side guard) ──────────
//
// Strip environment variables that can hijack process execution before they are
// forwarded to the IS to spawn the MCP server. Blocks exact (case-insensitive)
// loader/runtime keys and dangerous prefixes (LD_* / DYLD_* injection, NODE_*).
const MCP_ENV_BLOCKLIST_EXACT = new Set(
  ["PATH", "HOME", "USER", "SHELL", "NODE_OPTIONS", "PYTHONPATH", "IFS"].map(
    (k) => k.toUpperCase()
  )
);
const MCP_ENV_BLOCKLIST_PREFIXES = ["LD_", "DYLD_", "NODE_"];

function isBlockedEnvKey(key: string): boolean {
  const upper = key.toUpperCase();
  if (MCP_ENV_BLOCKLIST_EXACT.has(upper)) return true;
  return MCP_ENV_BLOCKLIST_PREFIXES.some((p) => upper.startsWith(p));
}

function stripDangerousEnv(
  env: Record<string, string>
): Record<string, string> {
  const safe: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (!isBlockedEnvKey(k)) safe[k] = v;
  }
  return safe;
}

// ── mcp:// handler (Model Context Protocol tool call, bridged via the IS) ─────
//
// Architecture: the live MCP *client* (process spawn / HTTP transport / pooled
// connections) lives ONLY in the Intelligence Service — `mcp-client-manager.ts`
// owns every `@modelcontextprotocol/sdk` `Client`. The backend deliberately
// never holds MCP connections; it DELEGATES to the IS over HTTP, exactly like
// the `mcpServers.ping` / `mcpServers.listTools` tRPC routes already do
// (`fetch(${hubUrl}/api/mcp/...)`). This handler is the third such delegation —
// it REUSES the IS client rather than re-implementing one here.
//
// Flow:
//   (1) resolve `mcp://<server-slug>` → an `mcpServers` row (pod-wide, mirroring
//       the dispatcher's pod-wide `tools` lookup);
//   (2) resolve the MCP tool name (`tool.config.toolName`, else `input.path`)
//       and its arguments (`input.body`);
//   (3) optionally inject a vault-resolved secret into the server `env` — same
//       grant-gated `resolveVaultSecret` the vault handler uses;
//   (4) POST the call to the IS `/api/mcp/call` endpoint (it owns the client);
//   (5) map `{ content, isError }` back into the shared result shape.
const mcpHandler: SchemeHandler = async ({ input, tool }) => {
  const { userId, provider, path, body } = input;

  const serverSlug = provider.replace(/^mcp:\/\//, "").trim();
  if (!serverSlug) {
    return {
      success: false,
      status: 400,
      errorCode: "bad_request",
      error: 'mcp:// ref is missing a server slug (expected "mcp://<server>").',
    };
  }

  const toolConfig = (tool.config ?? {}) as Record<string, unknown>;

  // (1) Resolve the MCP server config — SCOPED + DETERMINISTIC.
  //     Scope to pod-wide rows (null workspaceId, always allowed) OR a row
  //     belonging to the acting workspace ONLY — never another workspace's
  //     enabled server. Order nulls-first so the
  //     pick is deterministic when both a pod-wide and a workspace row share the
  //     slug, then enforce enabled + approved below.
  const [server] = await db
    .select()
    .from(mcpServers)
    .where(
      and(
        eq(mcpServers.slug, serverSlug),
        input.workspaceId
          ? or(
              isNull(mcpServers.workspaceId),
              eq(mcpServers.workspaceId, input.workspaceId)
            )
          : isNull(mcpServers.workspaceId)
      )
    )
    .orderBy(asc(mcpServers.workspaceId))
    .limit(1);

  if (!server || !server.enabled) {
    return {
      success: false,
      status: 404,
      errorCode: "not_found",
      error: `No MCP server found for "${serverSlug}". Register it under Settings → MCP Servers first.`,
    };
  }
  // Supply-chain gate: an MCP server must be explicitly approved before its
  // (potentially RCE-capable) tools can be executed. `approved` defaults false.
  if (!server.approved) {
    return {
      success: false,
      status: 403,
      errorCode: "bad_request",
      error: `MCP server "${serverSlug}" is not approved. An owner must approve it under Settings → MCP Servers before its tools can run.`,
    };
  }

  // (2) Which tool on that server, and with what arguments.
  const mcpToolName =
    (typeof toolConfig.toolName === "string" && toolConfig.toolName) ||
    (path ? path.replace(/^\//, "") : "");
  if (!mcpToolName) {
    return {
      success: false,
      status: 400,
      errorCode: "bad_request",
      error:
        "mcp:// tool requires a tool name — set tool.config.toolName (or pass it as the path).",
    };
  }
  const toolArguments = (body ?? {}) as Record<string, unknown>;

  // (3) Optional vault-resolved secret, injected into the server env under the
  //     configured key. Grant-gated exactly like the vault handler — never logged.
  const env: Record<string, string> = { ...(server.env ?? {}) };
  const vaultRef =
    typeof toolConfig.vaultRef === "string" ? toolConfig.vaultRef : undefined;
  const vaultEnvKey =
    typeof toolConfig.vaultEnvKey === "string"
      ? toolConfig.vaultEnvKey
      : undefined;
  // Reject a vault injection that targets a process-hijacking env key.
  if (vaultEnvKey && isBlockedEnvKey(vaultEnvKey)) {
    return {
      success: false,
      status: 400,
      errorCode: "bad_request",
      error: `vaultEnvKey "${vaultEnvKey}" is a disallowed environment variable and cannot receive an injected secret.`,
    };
  }
  if (vaultRef && vaultEnvKey) {
    const vaultId = vaultRef.replace(/^vault:\/\//, "");
    const field =
      typeof toolConfig.field === "string" ? toolConfig.field : undefined;
    let secret: string | null;
    try {
      secret = await resolveVaultSecret(vaultId, userId, field, {
        requireGrant: true,
        redeemer: { agentUserId: userId },
      });
    } catch (err) {
      if (err instanceof AccountOfAnotherError) return accountOfAnotherResult();
      return {
        success: false,
        status: 403,
        errorCode: "bad_request",
        error: `Vault grant check failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    if (!secret) {
      return {
        success: false,
        status: 404,
        errorCode: "not_found",
        error: `Vault secret "${vaultId}" could not be resolved for MCP server "${serverSlug}".`,
      };
    }
    env[vaultEnvKey] = secret;
  }

  // (4) Delegate to the IS — it owns the MCP client/connection pool.
  let hubUrl: string;
  let hubApiKey: string;
  try {
    const resolved = await resolveIntelligenceService({
      userId,
      workspaceId: server.workspaceId ?? undefined,
    });
    hubUrl = resolved.endpoint;
    hubApiKey = resolved.serviceApiKey;
  } catch (err) {
    return {
      success: false,
      status: 503,
      errorCode: "unavailable",
      error: `Intelligence Service unavailable for MCP execution: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // Defense-in-depth: strip process-hijacking env keys from the MERGED env
  // (server-configured + vault-injected) before it crosses to the IS spawner.
  const safeEnv = stripDangerousEnv(env);

  // (5) Auth header for an http server (0257), under the ONE vault policy —
  //     so an approved replay authenticates exactly as the chat path does.
  let authHeaders: Record<string, string> | undefined;
  if (server.auth) {
    const authRes = await resolveMcpServerAuthHeader(
      server.auth,
      {
        userId,
        agentUserId: input.agentUserId,
        workspaceId: input.workspaceId,
      },
      server.workspaceId
    );
    if (!authRes.ok) {
      if (authRes.error === accountRefusalMessage())
        return accountOfAnotherResult();
      return {
        success: false,
        status: 403,
        errorCode: "bad_request",
        error: `MCP server "${serverSlug}" could not authenticate: ${authRes.error}`,
      };
    }
    authHeaders = authRes.headers;
  }

  let res: Response;
  try {
    res = await fetch(`${hubUrl}/api/mcp/call`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": hubApiKey,
      },
      body: JSON.stringify({
        server: {
          id: server.slug,
          name: server.name,
          transport: server.transport,
          command: server.command,
          args: server.args,
          url: server.url,
          env: safeEnv,
          headers: authHeaders,
          enabled: server.enabled,
        },
        name: mcpToolName,
        arguments: toolArguments,
      }),
    });
  } catch (err) {
    return {
      success: false,
      status: 502,
      errorCode: "unavailable",
      error: `MCP call to the Intelligence Service failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // The IS exposes POST /api/mcp/call (it owns the MCP client). A 404 from it is
  // therefore a genuine "tool/endpoint not found at the IS" — surface it as an
  // upstream-unavailable 502, never 501-not-implemented.
  if (res.status === 404) {
    return {
      success: false,
      status: 502,
      errorCode: "unavailable",
      error: `Intelligence Service returned 404 for MCP tool "${mcpToolName}" on server "${serverSlug}" (tool or endpoint not found).`,
    };
  }

  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // keep as text if not JSON
  }

  if (!res.ok) {
    const errMsg =
      parsed && typeof parsed === "object" && "error" in parsed
        ? String((parsed as { error: unknown }).error)
        : `Intelligence Service returned ${res.status}`;
    return {
      success: false,
      status: res.status,
      errorCode: res.status >= 500 ? "unavailable" : "bad_request",
      error: errMsg,
    };
  }

  // (5) Map the MCP CallToolResult. The IS returns the SDK result shape:
  //     { content: [...], isError?: boolean }. An MCP-level error (isError)
  //     is a failed call surfaced with its content (so the caller sees why).
  const result = (parsed ?? {}) as { content?: unknown; isError?: boolean };
  if (result.isError === true) {
    return {
      success: false,
      status: 502,
      errorCode: "unavailable",
      body: result.content ?? result,
      error: `MCP tool "${mcpToolName}" returned an error result.`,
    };
  }

  return {
    success: true,
    status: 200,
    body: result.content ?? result,
  };
};

// ── code-host:// handler (the person's verified GitHub connection) ─────────
//
// The token is minted per call by the pod's Control Plane from the person's
// VERIFIED code-host connection, narrowed to the call's repository and to
// read levels for a read (`code-host-credential.ts` has the rule), and sent
// to GitHub's API only: the host is fixed, a redirect is refused (the
// headers carry the token), and a `baseUrlOverride` is refused.
const codeHostHandler: SchemeHandler = async ({ input }) => {
  const host = parseCredentialRef(input.provider)?.target.toLowerCase();
  if (host !== CODE_HOST_GITHUB) {
    return {
      success: false,
      status: 400,
      errorCode: "bad_request",
      error: `"${input.provider}" names no code host this pod reaches; the one it reaches is code-host://${CODE_HOST_GITHUB}.`,
    };
  }
  if (input.baseUrlOverride) {
    return {
      success: false,
      status: 400,
      errorCode: "bad_request",
      error:
        "A code-host:// call goes to GitHub's API only: baseUrlOverride is refused. Nothing was sent.",
    };
  }
  const pass = await codeHostToken({
    userId: input.userId,
    sessionId: input.sessionId ?? null,
    method: input.method,
    path: input.path,
    verb: input.verb ?? null,
    verbAct: input.verbAct ?? null,
  });
  if (!pass.ok) return pass.result;

  const target = composeVaultUrl(GITHUB_API_BASE_URL, input.path);
  if (!target.ok) return target.result;
  // Custom headers first, without any spelling of Authorization: the token
  // set below always wins.
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.headers ?? {})) {
    if (k.toLowerCase() !== "authorization") headers[k] = v;
  }
  if (input.body !== undefined) headers["Content-Type"] = "application/json";
  headers.Authorization = `Bearer ${pass.token}`;
  const sent = await sendVaultRequest(
    target.url,
    {
      method: input.method.toUpperCase(),
      headers,
      body: input.body === undefined ? undefined : JSON.stringify(input.body),
    },
    target.allowedPorts
  );
  return sent.result;
};

/**
 * TEST-ONLY handle on the vault:// handler, so its HTTP behaviour (legacy static
 * key AND the session mode) is pinned at the handler seam with `fetch` mocked —
 * driving it through `triggerProviderAction` would need the whole gate + audit
 * stack faked. Not a public API: production code dispatches via SCHEME_HANDLERS.
 */
export const __vaultHandlerForTests = vaultHandler;

/**
 * scheme → handler. Typed over `CREDENTIAL_REF_SCHEMES` (@synap-core/types
 * capability-manifest), the list the install check accepts: a handler added
 * here without its scheme there (or the reverse) does not compile, so the
 * install can never accept a ref this table cannot call. Adding a connector
 * type = one entry there + one entry here (and a row in the skill
 * `skills/synap-market/connect-a-capability.md`, held equal to that list by
 * `__tripwires__/connect-a-capability-skill-drift.test.ts`).
 */
const SCHEME_HANDLERS: Record<CredentialRefScheme, SchemeHandler> = {
  nango: brokerHandler,
  vault: vaultHandler,
  mcp: mcpHandler,
  "code-host": codeHostHandler,
};

/**
 * The credential schemes a connection BROKER holds (their handler is
 * `brokerHandler`), derived from the table above: a broker is never a
 * source's name (`CONNECTION_BROKERS`, Sources wave 9783abbc, defect 6; held
 * by `sources-honour-the-source-contract.tripwire.test.ts`).
 */
export const BROKER_SCHEMES: readonly CredentialRefScheme[] = (
  Object.keys(SCHEME_HANDLERS) as CredentialRefScheme[]
).filter((scheme) => SCHEME_HANDLERS[scheme] === brokerHandler);

/**
 * The tool a provider call names, as the dispatch finds it: `provider` is a
 * credentialRef (`scheme://rest`) or a tool name or id, looked up pod-wide and
 * in `workspaceId`, a tool of that space first. One lookup for the call
 * (`triggerProviderAction`) and for the reading of whose account it uses
 * before it runs ({@link providerCallUsesSharedKey}).
 */
async function findProviderTool(
  provider: string,
  workspaceId: string | null | undefined,
  /** The caller's open transaction, when it reads inside one. */
  reader: Pick<typeof db, "select"> = db
): Promise<
  | { ok: true; tool: ToolRow; credentialRef: string }
  | { ok: false; result: TriggerProviderActionResult }
> {
  let tool: ToolRow | undefined;
  let credentialRef: string;

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(provider)) {
    // credentialRef path — exactly as before.
    credentialRef = provider;
    [tool] = await reader
      .select()
      .from(tools)
      .where(and(eq(tools.credentialRef, provider), isNull(tools.workspaceId)))
      .limit(1);

    if (!tool) {
      return {
        ok: false,
        result: {
          success: false,
          status: 404,
          errorCode: "not_found",
          error: `Tool not found for provider: ${provider}`,
        },
      };
    }
  } else {
    // Tool name/id path — load by `name` (or `id`) scoped pod-wide, plus the
    // acting workspace when supplied, then continue with the row's credentialRef.
    const scope = workspaceId
      ? or(isNull(tools.workspaceId), eq(tools.workspaceId, workspaceId))
      : isNull(tools.workspaceId);
    // `tools.id` is a uuid column — comparing it to a non-uuid string throws a
    // Postgres cast error (22P02), so only match by id when `provider` IS a uuid.
    const nameOrId = isUuid(provider)
      ? or(eq(tools.name, provider), eq(tools.id, provider))
      : eq(tools.name, provider);
    const matches = await reader
      .select()
      .from(tools)
      .where(and(nameOrId, scope));

    if (matches.length === 0) {
      return {
        ok: false,
        result: {
          success: false,
          status: 404,
          errorCode: "not_found",
          error: `Tool not found for name: ${provider}`,
        },
      };
    }
    if (matches.length > 1) {
      // Scope precedence: a workspace-scoped tool OVERRIDES a pod-wide tool of
      // the same name (standard overlay semantics — the workspace row is the
      // deliberate, more-specific binding). Only a set that is still ambiguous
      // AFTER applying precedence (e.g. two pod-wide rows, or two rows in the
      // same workspace) is a genuine conflict the caller must disambiguate.
      const wsScoped = workspaceId
        ? matches.filter((m) => m.workspaceId === workspaceId)
        : [];
      const podWide = matches.filter((m) => m.workspaceId == null);
      if (wsScoped.length === 1) {
        tool = wsScoped[0]!;
      } else if (wsScoped.length === 0 && podWide.length === 1) {
        tool = podWide[0]!;
      } else {
        return {
          ok: false,
          result: {
            success: false,
            status: 400,
            errorCode: "bad_request",
            error: `Tool name "${provider}" is not unique (${matches.length} matches). Use the tool's credentialRef or id.`,
          },
        };
      }
    } else {
      tool = matches[0]!;
    }
    // An anchor of several ways to connect holds no credential of its own:
    // the pick below gives it one. Anything else without one is refused there.
    credentialRef = tool.credentialRef ?? "";
  }
  return { ok: true, tool: tool!, credentialRef };
}

/**
 * Execute an agnostic provider tool, dispatching by the tool's credentialRef
 * SCHEME (`scheme://rest`):
 *   - `vault://` → injects the decrypted API key into a config-driven HTTP call.
 *   - `nango://` → the connection broker (`brokerHandler`): the acting user's
 *     OAuth connection, proxied through `resolveBroker`.
 *   - `mcp://`   → bridged to the resolved MCP server's tool call (mcpHandler)
 *   - `code-host://github` → GitHub's API with a token the Control Plane
 *     mints from the person's verified connection (codeHostHandler)
 *
 * Returns a structured result so both the REST endpoint (needs status codes for
 * its HTTP response) and the proposal-approval executor (needs success/result)
 * can consume the same code path.
 */
export async function triggerProviderAction(
  input: TriggerProviderActionInput
): Promise<TriggerProviderActionResult> {
  const { provider, workspaceId } = input;

  if (input.fileBody && input.body !== undefined) {
    return {
      success: false,
      status: 400,
      errorCode: "bad_request",
      error:
        "A provider call carries either a JSON body or a file body, not both.",
    };
  }

  // Stage worker ceiling (work model L4): a WRITE made inside a worker's
  // session — auto, to be filed, or an approved replay — is not made past the
  // day's irreversible-send ceiling (see worker-send-ceiling.ts). A read sends
  // nothing.
  if (!/^(GET|HEAD|OPTIONS)$/i.test(input.method)) {
    const ceiling = await refuseWorkerSendPastCeiling({
      sessionId: input.sessionId,
      replay: !!input.alreadyApproved,
    });
    if (ceiling) {
      return {
        success: false,
        status: 429,
        errorCode: "unavailable",
        error: ceiling.message,
        errorClass: "transient",
      };
    }
  }

  // ── Resolve the tool row + its credentialRef ───────────────────────────────
  // `provider` is EITHER a credentialRef (`scheme://rest`, the original form) OR
  // a bare tool NAME (or id). A scheme is what makes a string a credentialRef, so
  // the same regex that picks the handler also disambiguates the two cases:
  //   - matches `^scheme://` → credentialRef, resolve as before (BYTE-IDENTICAL)
  //   - no scheme            → tool name/id, load the row and use ITS credentialRef
  // Either way we end with a `tool` row whose `credentialRef` drives the existing
  // scheme dispatch unchanged.
  const found = await findProviderTool(provider, workspaceId);
  if (!found.ok) return found.result;
  let tool: ToolRow = found.tool;
  let credentialRef = found.credentialRef;

  // ── Several ways to connect (design 26e884d9, slice M2) ────────────────────
  // From here `tool` is the row the call is MADE with (its credential, config,
  // kind, handler) and `govTool` the row it is GOVERNED by (approval, gate,
  // grants, a verb's own tools, the proposal's target). One row for a plain
  // tool. A way's own row is never governed by itself: a call that reached
  // one (by its credentialRef, name or id) is governed by its anchor, with
  // that way pinned.
  let govTool: ToolRow = tool;
  let usedWay: string | null = null;
  let accountHintOverride: string | null = null;
  const ways = await waysToConnectOf(tool, credentialRef);

  // ── A live source is read through its declared verbs only ───────────────────
  // A tool that declares a `mode: "live"` kind keeps nothing of that service
  // and hands none of it to an AI or a script. A raw call (the tool-execute
  // door, a provider.action replay) and a code skill's bridge call (`verbAct`)
  // would read it with the person's connection, so only a declarative verb
  // (`verb`, never `verbAct`) reaches the provider; the verbs the live mapping
  // names are held to the live read by the capability runner (`live-verbs.ts`).
  // `metadata.sync` sits on the ANCHOR of a tool with ways to connect: a call
  // that names a way's row is tested on its anchor too.
  const declaresLive =
    toolHasLiveKind(tool.metadata) ||
    (ways !== null && toolHasLiveKind(ways.anchor.metadata));
  if (declaresLive && (!input.verb || input.verbAct)) {
    return {
      success: false,
      status: 403,
      errorCode: "bad_request",
      error: LIVE_SOURCE_REFUSAL,
      errorClass: "permission",
    };
  }

  if (!ways && !credentialRef) {
    return {
      success: false,
      status: 400,
      errorCode: "bad_request",
      error: `Tool "${provider}" has no credentialRef and cannot be executed.`,
    };
  }
  // ── An approved request keeps its asker's account ─────────────────────────
  // Before the pick, so the approver is told who can approve it and not that
  // they have no connection of their own. With the way unknown (a request
  // filed before it was recorded), one personal way is enough to refuse.
  const reviewedWay = ways
    ? (ways.pinnedByRow ??
      input.authMethod ??
      input.reviewedKeys?.[ways.anchor.id]?.way ??
      null)
    : null;
  const askersAccount = await askersAccountRefusal({
    askedAs: input.askedAs,
    runsAs: input.userId,
    rows: ways
      ? ways.rows.filter((w) => !reviewedWay || wayKey(w) === reviewedWay)
      : [tool],
  });
  if (askersAccount) {
    return {
      success: false,
      status: 409,
      errorCode: "bad_request",
      errorClass: "permission",
      error: askersAccount,
    };
  }
  if (ways) {
    if (
      ways.pinnedByRow &&
      input.authMethod &&
      input.authMethod !== ways.pinnedByRow
    ) {
      return {
        success: false,
        status: 400,
        errorCode: "bad_request",
        error: `"${provider}" is the "${ways.pinnedByRow}" way to connect "${ways.anchor.name}", not "${input.authMethod}". Nothing ran.`,
      };
    }
    // The verb this call serves: named by the caller (a declarative verb),
    // else the decided verb running it (`verbAct`), and only on its OWN tool.
    const verb =
      input.verb ??
      (input.verbAct && input.verbAct.toolIds.includes(ways.anchor.id)
        ? await skillNameOf(input.verbAct.skillId)
        : null);
    const picked = await pickWayToConnect({
      anchor: ways.anchor,
      ways: ways.rows,
      pinned: reviewedWay,
      verb,
      input,
    });
    if (!picked.ok) return picked.result;
    govTool = ways.anchor;
    tool = picked.row;
    credentialRef = picked.ref;
    accountHintOverride = picked.accountHint;
    usedWay = wayKey(picked.row);
  }

  // ── Dynamic auth binding — resolve the effective credential per principal ───
  // A non-static tool resolves its credential per the acting user/agent or the
  // run's subject entity (a `provides_credential` link). `static` tools keep the
  // ref resolved above, byte-identical. A binding with no bound credential 400s.
  // A runtime connection selector ALSO routes through the resolver (even for a
  // `static` tool) so an explicit 1-of-N pick can override the static credential.
  const hasConnectionSelector =
    !!input.connectionSelector &&
    (!!input.connectionSelector.connectionId ||
      !!input.connectionSelector.contextObjectId);
  // A selector that pins a Nango account resolves to the tool's own nango:// ref
  // PLUS an account hint (the chosen 1-of-N connection); thread it to the handler.
  // A way to connect was resolved by the pick above (binding and selector
  // included).
  if (
    !ways &&
    (!usesToolCredential(tool.authBinding) || hasConnectionSelector)
  ) {
    try {
      const resolved = await resolveBoundCredentialRef(tool, {
        userId: input.userId,
        agentUserId: input.agentUserId ?? null,
        subjectId: input.subjectId ?? null,
        connectionSelector: input.connectionSelector ?? null,
      });
      credentialRef = resolved.ref;
      accountHintOverride = resolved.accountHint ?? null;
    } catch (e) {
      return {
        success: false,
        status: 400,
        errorCode: "bad_request",
        error:
          e instanceof Error
            ? e.message
            : "Credential binding could not be resolved.",
      };
    }
  }

  // ── An approved request uses the key it was reviewed with, or none ─────────
  const reviewed = input.reviewedKeys?.[govTool.id];
  if (reviewed?.key && reviewed.key !== credentialRef) {
    return {
      success: false,
      status: 409,
      errorCode: "bad_request",
      errorClass: "permission",
      error: reviewedKeyChangedMessage(govTool.name),
    };
  }

  // ── Capability-execution gate (Wave 3b chokepoint) ─────────────────────────
  // Both resolution paths converge here with a loaded `tool` row. This is THE
  // single point that consults (per-capability approval-state + grant + exec-mode)
  // so the ungoverned door (/connectors/tool-execute, IS callProvider) can no
  // longer diverge from the governed proposal door.
  //
  // BYPASS: an `alreadyApproved` run is the `capability/run` proposal executor
  // re-entering after a human clicked Approve — it is the governed door, so it
  // dispatches directly (exactly once). Only that executor (and the auto `run`
  // decision) may set the flag; no external caller supplies it. This preserves
  // the Door-2 `provider.action` behavior byte-for-byte (it never re-checked).
  // A call inside an already-decided verb, to one of ITS OWN required tools, is
  // that verb's act — see `verbAct`. The tool's approval floor still holds: an
  // unapproved tool falls through to the gate, which refuses it.
  // Only the vault:// handler writes its own HTTP body; the broker and MCP
  // doors carry JSON only, so a file body is refused there, before the gate.
  if (input.fileBody && !/^vault:\/\//i.test(credentialRef)) {
    return {
      success: false,
      status: 400,
      errorCode: "bad_request",
      error: `Files can be sent only to API-key (vault://) tools today; "${govTool.name}" takes a JSON body only.`,
    };
  }

  // A run's pod files go only to its verb's own tools: a skill cannot point
  // the bytes at another tool it can reach.
  if (
    input.fileBody &&
    input.fileToolIds &&
    !input.fileToolIds.includes(govTool.id)
  ) {
    return {
      success: false,
      status: 403,
      errorCode: "bad_request",
      error: `This run's files can be sent only to the tools its verb requires; "${govTool.name}" is not one of them. Nothing was sent.`,
    };
  }

  const coveredByVerb =
    !!input.verbAct &&
    govTool.approved === true &&
    input.verbAct.toolIds.includes(govTool.id);
  if (input.alreadyApproved && carriesRedactedSecret(input.body)) {
    // An approved replay of a call whose credential was redacted from the
    // proposal: sending the marker would be a broken call, never a leak.
    return {
      success: false,
      status: 409,
      errorCode: "bad_request",
      error:
        "This call carried a credential, which is never stored in a proposal — so it cannot be replayed. Grant the agent the verb and run it again.",
    };
  }
  if (!input.alreadyApproved && !coveredByVerb) {
    // SAFE-BY-DEFAULT actor resolution: the gate's owner-bypass keys off the
    // EFFECTIVE actor vs the tool's owner (`createdBy`). When an `agentUserId` is
    // present the effective actor is the AGENT (mirrors checkPermissionOrPropose's
    // `effectiveUserId = agentUserId || userId`), so owner-bypass does NOT fire
    // for the human owner — an agent is always grant-gated, never owner-bypassed.
    // When the actor is NOT the owner — an agent, a hub service-key call, or any
    // uncertain principal — the gate routes to `propose`, never auto-run. We do
    // NOT trust a request-supplied identity to upgrade to auto; only an APPROVED
    // capability + an explicit `auto` grant (or genuine owner) yields `run`.
    const effectiveActorUserId = input.agentUserId ?? input.userId;
    const decision = await gateCapabilityExecution({
      capabilityKind: "tool",
      capabilityId: govTool.id,
      tool: {
        id: govTool.id,
        approved: govTool.approved,
        createdBy: govTool.createdBy,
      },
      actorUserId: effectiveActorUserId,
      agentUserId: input.agentUserId ?? null,
      workspaceId: input.workspaceId ?? null,
      sessionId: input.sessionId ?? null,
      playbookId: input.playbookId ?? null,
      issuer: "connector.tool-execute",
    });

    if (decision.decision === "deny") {
      // The shared refusal: agent on a not-enabled tool → enable request +
      // "Nothing ran"; human → "Nothing ran" + Settings; policy deny → as-is.
      const refusal = await resolveNotEnabledRefusal({
        capability: {
          kind: "tool",
          id: govTool.id,
          name: govTool.name,
          approved: govTool.approved,
        },
        installed: true,
        reason: decision.reason,
        userId: input.userId,
        workspaceId: input.workspaceId ?? null,
        agentUserId: input.agentUserId ?? null,
        sessionId: input.sessionId ?? null,
      });
      return {
        success: false,
        status: 403,
        errorCode: "bad_request",
        error: refusal.message,
        ...(refusal.enableProposal
          ? { enableProposal: refusal.enableProposal }
          : {}),
      };
    }

    if (decision.decision === "dry-run") {
      // Build nothing external — return a stub echoing the intended call so a
      // playbook/skill test sees the shape without a real side effect.
      return {
        success: true,
        status: 200,
        body: {
          dryRun: true,
          provider,
          method: input.method,
          path: input.path,
          ...(input.fileBody
            ? { files: describeFileBody(input.fileBody) }
            : {}),
        },
      };
    }

    if (decision.decision === "propose") {
      if (input.fileBody) {
        // A proposal stores the call to replay it; a file body names storage
        // keys the host resolved for THIS run, so it is never stored. Files
        // leave only inside an act already decided (a verb's own tool).
        return {
          success: false,
          status: 409,
          errorCode: "bad_request",
          error: `Sending files to "${govTool.name}" needs this run to be approved first; the call was not stored and nothing was sent.`,
        };
      }
      // The door PRODUCES a reviewable proposal that,
      // on approval, re-enters this same impl (Door 2) with `alreadyApproved`.
      // We carry the full provider call in `data` so the executor can replay it.
      // A workspace is NOT required — a null-workspace proposal routes to the
      // user's pod-wide review queue (workspace is an optional lens).
      const proposalWorkspaceId = input.workspaceId ?? null;
      const proposal = await createPendingProposal({
        userId: input.userId,
        // ATTRIBUTION IS ADDITIVE (routers/capture.ts:2745). Without an explicit
        // `createdBy` this row falls through `?? input.agentUserId` and lands
        // `createdBy = <agent>`, which drops it out of every human-floored
        // consumer (the revert surface, prior-capture lookup). Stamp the human;
        // `agentUserId` below carries the agent half.
        createdBy: input.userId,
        workspaceId: proposalWorkspaceId,
        targetType: "capability",
        targetId: govTool.id,
        // ONE literal, imported — a private `"run"` here classified every
        // external-dispatch run as objectWork, which never expires.
        proposalType: CAPABILITY_RUN_PROPOSAL_TYPE,
        data: {
          capabilityKind: "tool",
          capabilityId: govTool.id,
          // The review names the tool the call, and its key, go to.
          name: govTool.name,
          provider,
          method: input.method,
          path: input.path,
          // A proposal row is READ by reviewers and agents — a credential in
          // the call (e.g. a repo mount's `authorization_token`) is never
          // stored with it. The replay refuses such a body (below).
          body: input.body ? redactSecretKeys(input.body) : null,
          accountHint: input.accountHint ?? null,
          baseUrlOverride: input.baseUrlOverride ?? null,
          // Persist the run-time connection pick so the approve replay resolves
          // the SAME credential the caller selected (else it silently falls back
          // to the capability's default connection).
          connectionSelector: input.connectionSelector ?? null,
          // The way to connect the pick chose (several ways, design
          // 26e884d9): the replay pins it, so the approved run acts with the
          // identity that was reviewed (the bot, or the person). Null for a
          // plain tool.
          authMethod: usedWay,
          // The key it is reviewed with: the replay uses that one or refuses.
          reviewedKeys: { [govTool.id]: reviewedKeyOf(credentialRef, usedWay) },
          workspaceId: proposalWorkspaceId,
          agentUserId: input.agentUserId ?? null,
          sessionId: input.sessionId ?? null,
          playbookId: input.playbookId ?? null,
        },
        agentUserId: input.agentUserId ?? undefined,
        sessionId: input.sessionId ?? null,
        notificationDescription: `Run tool ${govTool.name}`,
      });
      const waits = waitsForAccountOwner(proposal, input.userId);
      return {
        success: true,
        status: 202,
        proposed: true,
        proposalId: proposal.id,
        ...(waits ? { hint: waits } : {}),
      };
    }
    // decision.decision === "run" → consume one grant use, then dispatch.
    // CONSUME-ON-RUN: the gate's grant lookup is NON-CONSUMING, so a `run` verdict
    // for an AGENT (the gate already required a grant to exist — no grant routes to
    // propose) must spend one use here. This is the serialization point for capped
    // ('once') grants. The owner/operator door (no agentUserId) has no grant to
    // consume and is skipped. If the grant was exhausted in the race window,
    // fail closed rather than dispatch the credentialed call ungoverned.
    if (input.agentUserId) {
      const consumed = await resolveCapabilityGrant("tool", govTool.id, {
        agentUserId: input.agentUserId,
        workspaceId: input.workspaceId ?? null,
      });
      if (!consumed.ok) {
        return {
          success: false,
          status: 403,
          errorCode: "bad_request",
          error: `Capability grant could not be consumed (${consumed.code}). The grant may have just expired, been revoked, or been exhausted.`,
        };
      }
    }
  }

  // ── Parse scheme://rest from the resolved credentialRef and pick the handler ─
  const scheme = parseCredentialRef(credentialRef)?.scheme;
  const handler =
    scheme && Object.hasOwn(SCHEME_HANDLERS, scheme)
      ? SCHEME_HANDLERS[scheme as CredentialRefScheme]
      : undefined;
  if (!scheme || !handler) {
    return {
      success: false,
      status: 400,
      errorCode: "bad_request",
      error: `Unsupported provider scheme. Supported: ${Object.keys(
        SCHEME_HANDLERS
      )
        .map((s) => `${s}://`)
        .join(", ")}. Got: ${credentialRef}`,
    };
  }

  // ── Kind-gate per scheme (applied to the resolved tool) ────────────────────
  const allowedKinds = SCHEME_ALLOWED_KINDS[scheme] ?? ["provider", "external"];
  if (!allowedKinds.includes(tool.kind)) {
    return {
      success: false,
      status: 400,
      errorCode: "bad_request",
      error: `Tool kind "${tool.kind}" is not executable for ${scheme}://. Expected one of: ${allowedKinds.join(", ")}.`,
    };
  }

  // ── Dispatch ───────────────────────────────────────────────────────────────
  // The handlers parse `provider` from the credentialRef scheme — so when the
  // caller passed a bare tool name, forward the resolved credentialRef instead
  // (handlers strip the scheme prefix off `input.provider`). When the caller
  // already passed a credentialRef, `credentialRef === provider`, so this is a
  // no-op for the existing path.
  const dispatchInput: TriggerProviderActionInput =
    credentialRef === provider && accountHintOverride == null
      ? input
      : {
          ...input,
          provider: credentialRef,
          ...(accountHintOverride != null
            ? { accountHint: accountHintOverride }
            : {}),
        };
  // It names the request it applies but runs outside it: whose account it may
  // use is not known, so it uses none.
  if (input.sourceProposalId && !getApprovedRequest()) {
    return accountOfAnotherResult();
  }
  // A LinkedIn action through a verb's provider call (a code skill's
  // connection request or message, which reaches no send door): spent from
  // the account's day first, and a held one is not sent; a "slow down"
  // answer pauses the account (`linkedin-account-limits.ts`).
  const linkedinAction = linkedinProviderAction(input.method, input.path);
  const linkedinAccount = linkedinAction
    ? await linkedinAccountOf(input.userId, linkedinAction.accountExternalId)
    : null;
  let result: TriggerProviderActionResult;
  if (linkedinAction && linkedinAccount) {
    const guarded = await guardLinkedinAction({
      accountRowId: linkedinAccount.id,
      kind: linkedinAction.kind,
      call: () => handler({ input: dispatchInput, tool }),
      // Unipile names the refusal in its body's `type`
      // (`errors/checkpoint_error`), which the error text leaves out.
      refusalOf: (r) =>
        r.success
          ? null
          : {
              status: r.status,
              message: [r.error, providerErrorType(r.body)]
                .filter(Boolean)
                .join(" "),
            },
    });
    if ("uncounted" in guarded) {
      return {
        success: false,
        status: 503,
        errorCode: "unavailable",
        error: LINKEDIN_UNCOUNTED,
        errorClass: "transient",
      };
    }
    if ("held" in guarded) {
      return {
        success: false,
        status: 429,
        errorCode: "unavailable",
        error: guarded.held.reason,
        errorClass: "transient",
        held: guarded.held,
      };
    }
    result = guarded.paused
      ? { ...guarded.result, held: guarded.paused }
      : guarded.result;
  } else {
    result = await handler({ input: dispatchInput, tool });
  }

  // P1 — stamp the structured failure scalars at the SINGLE dispatcher exit, from
  // data already in scope: the classifier maps the result's own {status, error,
  // errorCode}; providerRef is the tool's providerConfigKey (else the scheme-
  // stripped credentialRef). One place, so every scheme handler's failure return
  // (nango/vault/mcp) carries them without touching each of its ~25 return sites.
  if (!result.success) {
    if (result.errorClass === undefined) {
      result.errorClass = classifyDispatchFailure({
        status: result.status,
        message: result.error,
        errorCode: result.errorCode,
      });
    }
    if (result.providerRef === undefined) {
      const cfgKey = (tool.config as Record<string, unknown> | null | undefined)
        ?.providerConfigKey;
      result.providerRef =
        typeof cfgKey === "string" && cfgKey
          ? cfgKey
          : credentialRef.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "") || undefined;
    }
    // When to retry a rate limit, and a provider-side setup's own fix link:
    // read here, where the response's headers and message still are.
    const detail = dispatchFailureDetail({
      errorClass: result.errorClass,
      message: result.error,
      headers: result.headers,
      provider: result.providerRef ?? provider,
    });
    if (detail.retryAt && result.retryAt === undefined) {
      result.retryAt = detail.retryAt;
    }
    if (detail.setupUrl && result.setupUrl === undefined) {
      result.setupUrl = detail.setupUrl;
    }
  }

  // Mirror this call's AUTH outcome onto the connection-health store so the
  // catalog's "connected" means USABLE. Only auth-class failures move the counter
  // (a provider/transient 500 is not a credential problem); a success clears it.
  // Fire-and-forget: health is eventually-consistent and must not add latency.
  if (result.connectionId) {
    if (result.success) {
      void mirrorConnectionAuthOutcome(result.connectionId, "ok");
    } else if (result.errorClass === "auth") {
      void mirrorConnectionAuthOutcome(result.connectionId, "auth_fail");
    }
  }

  // Universal-sink audit append (this wave): every actually-dispatched provider
  // call (nango/vault/mcp — covers Nango-backed connectors, direct API-key
  // providers, and MCP tool calls alike) that REACHED the external system
  // leaves a `{scheme}.action.completed` event, closing the gap where a
  // provider send/proxy call was unresolvable by `diagnose`. Only a
  // successful call is audited here — a failed call never left the pod state
  // this wave is closing (the caller's own error path is unchanged).
  // audit is best-effort: append failure is logged, never fails a completed send
  // (see `recordExternalAction`'s docstring).
  if (result.success) {
    const correlationId = randomUUID();
    try {
      await recordExternalAction({
        channel: scheme,
        action: "action",
        userId: input.userId,
        workspaceId: input.workspaceId ?? null,
        agentUserId: input.agentUserId ?? null,
        sessionId: input.sessionId ?? null,
        correlationId,
        target: `${provider} ${input.method} ${input.path}`,
        status: "sent",
        data: {
          provider,
          tool: govTool.name,
          ...(usedWay ? { authMethod: usedWay } : {}),
          method: input.method,
          path: input.path,
          status: result.status,
          sourceProposalId: input.sourceProposalId ?? null,
          // The verb this call was part of (one governed act), when it was.
          viaVerbSkillId: coveredByVerb ? input.verbAct!.skillId : null,
          ...(input.fileBody
            ? { files: describeFileBody(input.fileBody) }
            : {}),
        },
      });
    } catch (err) {
      logger.error(
        {
          err,
          channel: scheme,
          action: "action",
          correlationId,
          provider,
          tool: govTool.name,
        },
        "recordExternalAction failed after a completed triggerProviderAction — audit row missing, send was NOT retried"
      );
    }
    return {
      ...result,
      correlationId,
      ...(usedWay ? { authMethod: usedWay } : {}),
    };
  }
  return usedWay ? { ...result, authMethod: usedWay } : result;
}

// ── Several ways to connect: the pick (design 26e884d9, slice M2) ────────────

/**
 * The ways to connect a resolved row belongs to, or `null` for a plain tool
 * (one with a credential of its own that is no way's row: no read at all, so
 * a plain tool dispatches exactly as before). A way's own row brings its
 * anchor, with that way pinned.
 */
async function waysToConnectOf(
  tool: ToolRow,
  /** The credential the row was resolved with ("" when it holds none). */
  credentialRef: string,
  /** The caller's open transaction, when it reads inside one. */
  reader: Pick<typeof db, "select"> = db
): Promise<{
  anchor: ToolRow;
  rows: ToolRow[];
  pinnedByRow: string | null;
} | null> {
  if (tool.methodOf) {
    const [anchor] = await reader
      .select()
      .from(tools)
      .where(eq(tools.id, tool.methodOf))
      .limit(1);
    // The FK cascades, so a way row always has its anchor; were it gone, the
    // row is called as the plain tool it then is.
    if (!anchor) return null;
    const rows = await reader
      .select()
      .from(tools)
      .where(eq(tools.methodOf, anchor.id));
    return { anchor, rows, pinnedByRow: tool.authMethod };
  }
  if (credentialRef) return null;
  const rows = await reader
    .select()
    .from(tools)
    .where(eq(tools.methodOf, tool.id));
  return rows.length > 0 ? { anchor: tool, rows, pinnedByRow: null } : null;
}

/**
 * The keys a verb's request is reviewed with: for each tool the verb declares,
 * what a call by this person would use now, resolved as the call itself is. A
 * tool that resolves to nothing now (not connected, or its connection could
 * not be read) has no entry. A tool with one way, held by the broker or a code
 * host, is not probed: there is no key to record.
 */
export async function reviewedKeysFor(
  toolIds: readonly string[],
  input: Pick<
    TriggerProviderActionInput,
    "userId" | "agentUserId" | "connectionSelector" | "verb"
  >
): Promise<ReviewedKeys> {
  if (toolIds.length === 0) return {};
  const call: TriggerProviderActionInput = {
    ...input,
    provider: "",
    method: "",
    path: "",
  };
  const selected =
    !!input.connectionSelector?.connectionId ||
    !!input.connectionSelector?.contextObjectId;
  const out: ReviewedKeys = {};
  const rows = await db
    .select()
    .from(tools)
    .where(inArray(tools.id, [...toolIds]));
  for (const tool of rows) {
    const ref = tool.credentialRef ?? "";
    const ways = await waysToConnectOf(tool, ref);
    if (ways) {
      const only = ways.rows.length === 1 ? ways.rows[0]! : null;
      if (only?.credentialRef && !/^vault:\/\//i.test(only.credentialRef)) {
        out[ways.anchor.id] = { way: wayKey(only), key: null };
        continue;
      }
      const picked = await pickWayToConnect({
        anchor: ways.anchor,
        ways: ways.rows,
        pinned: ways.pinnedByRow,
        verb: input.verb ?? null,
        input: call,
      });
      if (picked.ok) {
        out[ways.anchor.id] = reviewedKeyOf(picked.ref, wayKey(picked.row));
      }
      continue;
    }
    if ((tool.authBinding ?? "static") === "static" && !selected) {
      out[tool.id] = reviewedKeyOf(ref, null);
      continue;
    }
    try {
      const { ref: bound } = await resolveBoundCredentialRef(tool, {
        userId: input.userId,
        agentUserId: input.agentUserId ?? null,
        connectionSelector: input.connectionSelector ?? null,
      });
      out[tool.id] = reviewedKeyOf(bound, null);
    } catch (err) {
      if (!(err instanceof NoBoundCredential)) throw err;
    }
  }
  return out;
}

/** A skill's name by id (the verb a `verbAct` runs), or null. */
async function skillNameOf(skillId: string): Promise<string | null> {
  if (!isUuid(skillId)) return null;
  const [row] = await db
    .select({ name: skills.name })
    .from(skills)
    .where(eq(skills.id, skillId))
    .limit(1);
  return row?.name ?? null;
}

type WayProbe = WayAnswer<
  { ref: string; accountHint: string | null },
  { result: TriggerProviderActionResult }
>;

/**
 * Pick the way to connect a call uses (`ways-to-connect.ts` has the rule):
 * the ways the verb accepts, of those the first in preference order connected
 * with the acting person's OWN credential, else the first with a shared one.
 * A pinned way is used or refused, never swapped. A probe that FAILED (the
 * broker did not answer) ends the pick with that failure: a way that could
 * not be read is never taken as "not connected", which would quietly act as
 * another identity.
 */
async function pickWayToConnect(args: {
  anchor: ToolRow;
  ways: ToolRow[];
  pinned: string | null;
  verb: string | null;
  input: TriggerProviderActionInput;
}): Promise<
  | { ok: true; row: ToolRow; ref: string; accountHint: string | null }
  | { ok: false; result: TriggerProviderActionResult }
> {
  const { anchor, ways, pinned, verb, input } = args;
  const accepted = acceptedWays(
    ways,
    verbAcceptedWays(anchor.capabilities, verb)
  );
  let candidates = accepted;
  if (pinned) {
    const row = ways.find((w) => wayKey(w) === pinned);
    if (!row) {
      return {
        ok: false,
        result: {
          success: false,
          status: 400,
          errorCode: "bad_request",
          error: `"${anchor.name}" has no way to connect named "${pinned}" (its ways: ${ways
            .map((w) => `"${wayKey(w)}"`)
            .join(", ")}). Nothing ran.`,
        },
      };
    }
    if (!accepted.includes(row)) {
      return {
        ok: false,
        result: {
          success: false,
          status: 400,
          errorCode: "bad_request",
          error: `"${verb ?? anchor.name}" does not run with "${describeWay(row).label}"; it runs with ${accepted
            .map((w) => `"${describeWay(w).label}"`)
            .join(", ")}. Nothing ran.`,
          connectWith: accepted.map(describeWay),
        },
      };
    }
    candidates = [row];
  }

  let brokerList: Promise<
    | { ok: true; connections: SyncConnectorConnection[] }
    | { ok: false; result: TriggerProviderActionResult }
  > | null = null;
  const listBrokerConnections = () =>
    (brokerList ??= listBrokerConnectionsOf(input.userId));

  const pick = await pickOwnFirst(candidates, (row) =>
    probeWay(row, ways, input, listBrokerConnections, candidates.length === 1)
  );
  if (pick?.kind === "fault") return { ok: false, result: pick.result };
  if (pick) {
    const { ref, accountHint } = pick.answer;
    return { ok: true, row: pick.way, ref, accountHint };
  }
  const connectWith = candidates.map(describeWay);
  return {
    ok: false,
    result: {
      success: false,
      status: 424,
      errorCode: "bad_request",
      errorClass: "no_connection",
      error: noWayConnectedMessage({
        toolName: anchor.name,
        verb,
        ways: connectWith,
      }),
      connectWith,
    },
  };
}

async function listBrokerConnectionsOf(
  userId: string
): Promise<
  | { ok: true; connections: SyncConnectorConnection[] }
  | { ok: false; result: TriggerProviderActionResult }
> {
  const resolved = await resolveBroker("nango");
  if (!resolved.ok) {
    // No broker on this pod: no broker way can be connected (a fact). A
    // broker that is there and failing is a fault.
    if (resolved.reason === "not-configured")
      return { ok: true, connections: [] };
    return {
      ok: false,
      result: {
        success: false,
        status: 503,
        errorCode: "unavailable",
        error: `This pod's connection broker is unavailable (${resolved.reason}): ${resolved.error}`,
      },
    };
  }
  const listed = await resolved.broker.listConnectionsResult(userId);
  if (!listed.ok) {
    return {
      ok: false,
      result: {
        success: false,
        status: 503,
        errorCode: "unavailable",
        error: `Could not list your connections (${listed.reason}): ${listed.error}`,
      },
    };
  }
  return { ok: true, connections: listed.connections };
}

/**
 * Does the pod's own registry hold a broker account of this person that serves
 * this way? Read when the broker did not answer. Anything unsure counts as yes
 * (no capability found, an account not tagged with a way), since "no" lets a
 * shared credential act.
 */
async function hasOwnBrokerAccount(
  row: ToolRow,
  userId: string
): Promise<boolean> {
  const [edge] = await db
    .select({ capabilityId: links.toId })
    .from(links)
    .where(
      and(
        eq(links.fromType, "tool"),
        eq(links.fromId, row.methodOf ?? row.id),
        eq(links.linkType, "member_of"),
        eq(links.toType, "capability"),
        liveLinkWhere()
      )
    )
    .limit(1);
  if (!edge) return true;
  const own = await db
    .select({
      authMethod: secrets.authMethod,
      accountHint: secrets.accountHint,
      providerIntegrationId: secrets.providerIntegrationId,
    })
    .from(secrets)
    .where(
      and(
        eq(secrets.capabilityId, edge.capabilityId),
        eq(secrets.userId, userId),
        isNull(secrets.deletedAt)
      )
    );
  return own.some(
    (s) =>
      credentialKind(s) === "nango" &&
      (s.authMethod === null || s.authMethod === wayKey(row))
  );
}

/**
 * Is this way connected for the acting person, with which credential, and is
 * that credential their own (`own`) or a shared one?
 *   - a per-person binding, or a run that selected a connection: the
 *     capability's registry credential that serves this way (the resolver a
 *     plain tool uses, narrowed by `secretServesWay`);
 *   - a broker way (`nango://`): a live broker connection of the person for
 *     its provider (the account the call pinned, when it pinned one). Always
 *     their own: the broker lists nobody else's. One marked needs-reauth is a
 *     fault that asks them to reconnect it. With no answer from the broker,
 *     the registry says whether they have one (`hasOwnBrokerAccount`);
 *   - a code-host way (`code-host://`): their verified connection, always
 *     their own. The only way there is to use is not read here: its handler
 *     refuses it by itself, so the read would only cost a round trip;
 *   - a key way (`vault://<id>`): the key exists (who may use it is the
 *     vault policy's, applied by the handler as for any key);
 *   - a server way (`mcp://`): nothing per person to check, so shared.
 */
async function probeWay(
  row: ToolRow,
  ways: ToolRow[],
  input: TriggerProviderActionInput,
  listBrokerConnections: () => Promise<
    | { ok: true; connections: SyncConnectorConnection[] }
    | { ok: false; result: TriggerProviderActionResult }
  >,
  /** The one way this call can use (a pinned one, or the only one accepted). */
  onlyWay: boolean
): Promise<WayProbe> {
  const selected =
    !!input.connectionSelector &&
    (!!input.connectionSelector.connectionId ||
      !!input.connectionSelector.contextObjectId);
  if (!usesToolCredential(row.authBinding) || selected) {
    try {
      const resolved = await resolveBoundCredentialRef(row, {
        userId: input.userId,
        agentUserId: input.agentUserId ?? null,
        subjectId: input.subjectId ?? null,
        connectionSelector: input.connectionSelector ?? null,
        serves: (secret) =>
          secretServesWay(secret, wayKey(row), ways as WayRow[]),
      });
      return {
        kind: "connected",
        own: resolved.own === true,
        ref: resolved.ref,
        accountHint: resolved.accountHint ?? null,
      };
    } catch (e) {
      if (e instanceof NoBoundCredential) return { kind: "not_connected" };
      return {
        kind: "fault",
        result: {
          success: false,
          status: 400,
          errorCode: "bad_request",
          error:
            e instanceof Error
              ? e.message
              : "Credential binding could not be resolved.",
        },
      };
    }
  }
  const ref = row.credentialRef;
  const scheme = ref ? parseCredentialRef(ref)?.scheme : undefined;
  if (!ref || !scheme) return { kind: "not_connected" };
  if (scheme === "nango") {
    const listed = await listBrokerConnections();
    if (!listed.ok) {
      const known = await hasOwnBrokerAccount(row, input.userId).catch(
        () => true
      );
      return { kind: known ? "fault" : "unread", result: listed.result };
    }
    const config = (row.config ?? {}) as Record<string, unknown>;
    const providerConfigKey =
      typeof config.providerConfigKey === "string" && config.providerConfigKey
        ? config.providerConfigKey
        : ref.replace(/^nango:\/\//i, "");
    const pick = pickNangoConnection(
      listed.connections,
      providerConfigKey,
      input.accountHint,
      input.accountHint
        ? undefined
        : await defaultBrokerAccount(
            input.userId,
            listed.connections,
            providerConfigKey,
            row
          )
    );
    if (!pick.ok) return { kind: "not_connected" };
    const [dead] = await db
      .select({ id: secrets.id })
      .from(secrets)
      .where(
        and(
          eq(secrets.accountHint, pick.connection.connectionId),
          eq(secrets.connectionState, "needs_reauth"),
          isNull(secrets.deletedAt)
        )
      )
      .limit(1);
    if (dead) {
      return {
        kind: "fault",
        result: {
          success: false,
          status: 424,
          errorCode: "bad_request",
          errorClass: "auth",
          providerRef: providerConfigKey,
          error: `Your "${describeWay(row).label}" connection has expired. Nothing ran.${connectAffordance(providerConfigKey)}`,
          connectWith: [describeWay(row)],
        },
      };
    }
    return { kind: "connected", own: true, ref, accountHint: null };
  }
  if (scheme === "code-host" && !onlyWay) {
    const read = await codeHostConnected(input.userId);
    if (!read.ok) return { kind: "fault", result: read.result };
    return read.connected
      ? { kind: "connected", own: true, ref, accountHint: null }
      : { kind: "not_connected" };
  }
  if (scheme === "vault") {
    const id = ref.replace(/^vault:\/\//i, "");
    if (!isUuid(id)) return { kind: "not_connected" };
    const [key] = await db
      .select({ userId: secrets.userId, isPodWide: secrets.isPodWide })
      .from(secrets)
      .where(and(eq(secrets.id, id), isNull(secrets.deletedAt)))
      .limit(1);
    return key
      ? {
          kind: "connected",
          own: isOwnCredential(key, input.userId),
          ref,
          accountHint: null,
        }
      : { kind: "not_connected" };
  }
  return { kind: "connected", own: false, ref, accountHint: null };
}
