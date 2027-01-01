/**
 * Hub Protocol REST — connectors
 *
 * External action routes backed by the Nango sync connector. Lets IS tools
 * trigger Nango actions (external writes) on connected integrations.
 *
 * Static routes BEFORE any /:id dynamic route (Hono rule).
 */

import { sessionOfWrite } from "../_middleware/session.js";
import type { Context } from "hono";
import { createRoute, z } from "@hono/zod-openapi";
import { AskSchema } from "@synap-core/types/ask";
import {
  db,
  workspaceMembers,
  eq,
  and,
  getRequestGrant,
} from "@synap/database";
import {
  CONNECT_SERVICE_REQUIRED,
  connectAsksPerson,
  connectNeedsPerson,
  connectServiceOf,
} from "../../../connectors/connect-needs-person.js";
import {
  BrokerRefusalError,
  resolveBroker,
} from "../../../connectors/index.js";
import { readBrokerTrustDiagnostics } from "../../../connectors/broker-trust-diagnostics.js";
import {
  readTeamTools,
  teamToolRefusal,
  visibleProviders,
} from "../../../connectors/team-tools.js";
import { appReturnFor } from "../../../connectors/app-return.js";
import { sourcesConnectUrl } from "../../../utils/pod-admin-origin.js";
import { sourceDisplayName } from "@synap-core/types/service-marks";
import { isPodAdmin } from "../../../utils/workspace-role.js";
import { AccessContext } from "../../../access/index.js";
import {
  listSources,
  SOURCE_STORES,
  ServiceEntrySchema,
  SourceRowSchema,
} from "../../../services/sources/list-sources.js";
import { SOURCE_FEED_MAX_LIMIT } from "../../../services/event-sync/source-feed.js";
import { readSourceItems } from "../../../services/event-sync/source-items.js";
import { triggerProviderAction } from "../../../connectors/external-dispatch.js";
import { PROVIDER_PATH_MAX_CHARS } from "../../../connectors/provider-path.js";
import {
  materializeConnectorTools,
  providersAwaitingInstall,
} from "../../../connectors/materialize-tools.js";
import {
  disconnectOwnedConnection,
  reconcileLiveConnections,
} from "../../../services/capabilities/capability-nango-sync.js";
import {
  cancelConnectionReplacements,
  requestConnectionReplacement,
} from "../../../services/capabilities/connection-replacement.js";
import {
  deriveProviderConnection,
  providerConnectionMap,
} from "../../../services/capabilities/capability-catalog.js";
import {
  ConnectionSyncStatusSchema,
  getConnectionSyncStatus,
} from "../../../services/event-sync/connection-sync.js";

/** A broker that cannot answer, as the one JSON error every door returns. */
function brokerUnavailable(resolved: { reason: string; error: string }) {
  return resolved.reason === "not-configured"
    ? {
        status: 503 as const,
        body: { error: "No connection broker is configured on this pod" },
      }
    : {
        status: 503 as const,
        body: {
          error: `This pod's connection broker is unavailable (${resolved.reason}): ${resolved.error}`,
        },
      };
}
import { createHubProtocolCallerContext } from "../utils.js";
import { grantWriteDenial } from "../../../utils/grant-write-check.js";
import {
  checkPermissionOrPropose,
  proposedMessageFor,
} from "../../../utils/permission-check.js";
import { jsonGoverned } from "../proposal-response.js";
import {
  ErrorSchema,
  uuidQueryParam,
  trpcErrorResponses,
} from "./_codecs/_openapi.js";
import {
  hasScope,
  isPersonsOwnCall,
  logger,
  resolveActingContext,
  resolveActorId,
  type HubHono,
  type HubVariables,
  httpStatusForTrpcError,
} from "./_shared.js";

/** The answer of a call that asks: the person decides, nothing is cut yet. */
const DISCONNECT_PROPOSED = {
  description:
    "An agent's call, proposed for the person's review (`{ status: 'proposed', proposalId, reviewUrl }`)",
  content: {
    "application/json": {
      schema: z
        .object({
          status: z.literal("proposed"),
          proposalId: z.string(),
          reviewUrl: z.string().optional(),
          message: z.string().optional(),
        })
        .openapi("DisconnectProposed"),
    },
  },
};

/**
 * The one body of both disconnect doors. The person's own session or key
 * disconnects at once; any other credential (an agent's, Synap AI's turn, a
 * service's) files ONE request and the account stays connected until the
 * person approves it (`proposals/executors/connection.ts`). An account that is
 * not the person's is a 404 either way, before anything is filed.
 */
async function disconnectAnswer(
  c: Context<{ Variables: HubVariables }>,
  connectionId: string
): Promise<any> {
  try {
    const resolvedBroker = await resolveBroker("nango");
    if (!resolvedBroker.ok) {
      const unavailable = brokerUnavailable(resolvedBroker);
      return c.json(unavailable.body, unavailable.status);
    }
    const target = {
      broker: resolvedBroker.broker,
      userId: c.get("userId") as string,
      connectionId,
    };
    const refused = (outcome: { reason: string; error: string }) =>
      c.json(
        { error: outcome.error },
        outcome.reason === "not_found" ? 404 : 503
      );

    const asks = !isPersonsOwnCall(c);
    let name: string | null = null;
    if (asks) {
      const found = await disconnectOwnedConnection({
        ...target,
        checkOnly: true,
      });
      if (!found.ok) return refused(found);
      name = found.provider
        ? sourceDisplayName({ provider: found.provider })
        : null;
    }
    const perm = await checkPermissionOrPropose({
      userId: target.userId,
      agentUserId: c.get("agentUserId") as string | undefined,
      // A call that names no agent and is not the person's own is AI to the
      // gate, never the person.
      source: asks ? "intelligence" : undefined,
      workspaceId: null,
      subjectType: "connection",
      action: "delete_account",
      reasoning:
        "Disconnect this account: Synap stops reading it and acting with it until it is connected again.",
      data: { id: connectionId, ...(name ? { name } : {}) },
    });
    if ("denied" in perm && perm.denied) {
      return c.json({ error: perm.reason ?? "Not permitted" }, 403);
    }
    if ("proposalId" in perm && perm.proposalId) {
      return jsonGoverned(c, {
        status: "proposed" as const,
        proposalId: perm.proposalId,
        reviewUrl: perm.reviewUrl,
        message: proposedMessageFor(
          perm.proposalType,
          "Disconnecting this account was proposed: it stays connected until the person approves it."
        ),
      });
    }

    // Revoke + self-heal the registry, only for the caller's OWN connection.
    const outcome = await disconnectOwnedConnection(target);
    if (!outcome.ok) return refused(outcome);
    return c.json({ success: true }, 200);
  } catch (err) {
    logger.error({ err, connectionId }, "connection disconnect failed");
    return c.json(
      { error: err instanceof Error ? err.message : "Unknown error" },
      httpStatusForTrpcError(err)
    );
  }
}

/**
 * An agent's or a limited key's answer at the two connect doors: connecting
 * is the person's act (contract: `connectors/connect-needs-person.ts`).
 */
const ConnectNeedsPersonSchema = z
  .object({
    status: z.literal("needs_person"),
    provider: z.string(),
    connectUrl: z.string().nullable(),
    ask: AskSchema,
    message: z.string(),
  })
  .openapi("ConnectorNeedsPerson");

/**
 * Does this request ask the person instead of starting a connection? The
 * caller as the Hub auth door resolved it: an agent, the AI service, or a
 * limited key. Read before anything else the doors do: nothing is minted,
 * listed or reconciled for it.
 */
function asksPerson(c: { get: (k: string) => unknown }): boolean {
  return connectAsksPerson({
    agentUserId: (c.get("agentUserId") as string | undefined) ?? null,
    keyType: (c.get("keyType") as string | undefined) ?? null,
    grant: getRequestGrant() ?? null,
  });
}

/**
 * The team's choice of tools (`connectors/team-tools.ts`) for a caller who
 * asks the person to connect (an app's or a person's limited token): the same
 * refusal the person would meet at the connect page, said here so no link to
 * a refused page is handed out. An agent or the AI service only ASKS, for a
 * person it does not stand for here: it is not refused (the person's own
 * connect door is).
 */
async function toolNotOfferedFor(
  c: { get: (k: string) => unknown },
  service: string
) {
  if (c.get("keyType") === "is_internal") return null;
  // An app (its grant names it) acts for the person who connected it, even
  // when the pod holds it as an agent identity: it is refused like them.
  if (c.get("agentUserId") && !getRequestGrant()?.clientId) return null;
  return teamToolRefusal(c.get("userId") as string, service);
}

/**
 * Is this an APP's token: a limited key, not the AI service's, that names the
 * app it acts for (`grant.clientId`)? It
 * reads the pod's tools in the app's own shape (`appToolList`).
 */
function appClientIdOf(c: { get: (k: string) => unknown }): string | null {
  if (!asksPerson(c)) return null;
  if (c.get("keyType") === "is_internal") return null;
  // An app is named by its grant (`clientId`), whether the pod holds its key
  // as the person's own or as the app's agent identity: a plain agent names none.
  return getRequestGrant()?.clientId ?? null;
}

/** What an app is told about one tool: its name, where it stands, the way in. */
const AppToolSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    state: z.enum(["connected", "not_connected", "expired"]),
    connectUrl: z.string().nullable(),
    /**
     * Present (true) only while the account IS connected but its install
     * waits on a pod admin's approval. Optional on purpose: `state` keeps its
     * three values, so an app that never heard of this field reads "connected"
     * as before; one that has can say "waiting for an admin".
     */
    awaitingAdmin: z.literal(true).optional(),
  })
  .openapi("ConnectorAppTool");

export function registerConnectorsRoutes(app: HubHono): void {
  // ── GET /connectors/providers ─────────────────────────────────────────────
  app.openapi(
    createRoute({
      method: "get",
      path: "/connectors/providers",
      tags: ["Connectors"],
      summary: "List available connector providers and connection status",
      description:
        "For an app's person token (`tool.read`) the answer is the tools the team offers, as `{ id, name, state, connectUrl }`: nothing of anyone else's, no connection id. `?return=` (an https address of the app, whose origin is one of its registered redirect URIs) is where pod admin sends the person back after they connect.",
      request: {
        query: z.object({ return: z.string().max(2000).optional() }),
      },
      responses: {
        400: {
          description: "`return` is not an address this app registered",
          content: { "application/json": { schema: ErrorSchema } },
        },
        200: {
          description: "Provider list",
          content: {
            "application/json": {
              schema: z
                .object({
                  providers: z.array(
                    z.union([
                      z.object({
                        id: z.string(),
                        provider: z.string(),
                        displayName: z.string().optional(),
                        connected: z.boolean(),
                        connectionId: z.string().optional(),
                      }),
                      AppToolSchema,
                    ])
                  ),
                  // Discriminates "we couldn't check" from "nothing declared" —
                  // an empty `providers` alone conflates the two, which is the
                  // false diagnosis `synap status` would otherwise print.
                  nangoStatus: z.enum(["ok", "error"]),
                  nangoError: z
                    .object({
                      reason: z.enum([
                        "unreachable",
                        "unauthenticated",
                        "malformed",
                        // Resolver-level faults: the credential likely exists and
                        // could not be read. Distinct from "not configured", so a
                        // broken vault is not reported as an absent one.
                        "vault-unreadable",
                        "db-unavailable",
                        // A delivered relay key the vault cannot read.
                        "vault-unresolved",
                        // A CP-managed pod without its broker credential.
                        "broker-credential-missing",
                        "unsupported-scheme",
                        // The broker's list filled its page — not trusted.
                        "truncated",
                      ]),
                      message: z.string(),
                    })
                    .optional(),
                })
                .openapi("ConnectorProviderList"),
            },
          },
        },
        503: {
          description: "Not configured",
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c): Promise<any> => {
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
        return c.json(
          { error: "Insufficient scope: hub-protocol.read required" },
          403
        );
      }
      const resolved = await resolveBroker("nango");
      if (!resolved.ok) {
        // A configured-but-unreadable broker is a 200 `error` status, NOT a 503
        // "not configured". The two demand opposite fixes (restore the
        // credential vs. set one up), and reporting the first as the second is
        // the exact false diagnosis this door exists to prevent.
        if (resolved.reason === "not-configured") {
          return c.json({ error: "Nango not configured" }, 503);
        }
        return c.json(
          {
            providers: [],
            nangoStatus: "error" as const,
            nangoError: { reason: resolved.reason, message: resolved.error },
          },
          200
        );
      }
      const connector = resolved.broker;
      const userId = c.get("userId") as string;
      const [declared, listed] = await Promise.all([
        connector.listIntegrationsResult(),
        connector.listConnectionsResult(userId),
      ]);
      if (!declared.ok || !listed.ok) {
        const fault = !declared.ok
          ? declared
          : (listed as Extract<typeof listed, { ok: false }>);
        return c.json(
          {
            providers: [],
            nangoStatus: "error" as const,
            nangoError: { reason: fault.reason, message: fault.error },
          },
          200
        );
      }
      const providerConn = providerConnectionMap(listed.connections);

      // An app's person token: the offered tools, in the app's own shape.
      const appId = appClientIdOf(c);
      if (appId) {
        const asked = c.req.valid("query").return;
        const back = asked ? await appReturnFor(appId, asked) : null;
        if (asked && !back) {
          return c.json(
            {
              error:
                "`return` must be an https address on one of the redirect URIs your app registered.",
              code: "RETURN_NOT_REGISTERED",
            },
            400
          );
        }
        // Offered tools plus the accounts the person already holds, whoever
        // they are: an app shows the team's list, never a pod admin's own.
        const team = await readTeamTools();
        // Read-only: which of the held accounts wait on an admin's approval.
        // A failed read says nothing extra, never "connected" differently.
        const awaiting = await providersAwaitingInstall(
          listed.connections.map((conn) => conn.provider)
        ).catch(() => new Set<string>());
        const tools = visibleProviders(
          declared.integrations.map((i) => ({
            id: i.uniqueKey,
            provider: i.provider,
            displayName: i.displayName,
            connected: providerConn.has(i.uniqueKey),
          })),
          team,
          false
        );
        return c.json(
          {
            providers: tools.map((t) => {
              const mine = listed.connections.filter(
                (conn) => conn.provider === t.id
              );
              return {
                id: t.id,
                name: sourceDisplayName({
                  provider: t.id,
                  capabilityName: t.displayName,
                  fallback: t.provider,
                }),
                state:
                  mine.length === 0
                    ? ("not_connected" as const)
                    : mine.every((conn) => conn.hasError)
                      ? ("expired" as const)
                      : ("connected" as const),
                connectUrl: sourcesConnectUrl({
                  service: t.id,
                  appReturn: back ? { appId, url: back } : null,
                }),
                ...(mine.length > 0 && awaiting.has(t.id)
                  ? { awaitingAdmin: true as const }
                  : {}),
              };
            }),
            nangoStatus: "ok" as const,
          },
          200
        );
      }

      return c.json(
        {
          providers: declared.integrations.map((i) => ({
            id: i.uniqueKey,
            provider: i.provider,
            displayName: i.displayName,
            ...deriveProviderConnection(providerConn, i.uniqueKey),
          })),
          nangoStatus: "ok" as const,
        },
        200
      );
    }
  );

  // ── GET /connectors/broker-diagnostics ────────────────────────────────────
  //
  // WHY the broker is or is not usable: CP issuer trust, the owner's federated
  // identity link, relay credential presence + expiry, and the broker's reason.
  // Pod owners/admins only. Never returns key material. A failed read is a 503,
  // never a report of absent rows.
  app.openapi(
    createRoute({
      method: "get",
      path: "/connectors/broker-diagnostics",
      tags: ["Connectors"],
      summary: "Non-secret trust diagnostics for the connection broker",
      responses: {
        200: {
          description: "Broker trust diagnostics",
          content: {
            "application/json": {
              schema: z
                .object({
                  cpIssuer: z.object({
                    present: z.boolean(),
                    status: z
                      .enum(["pending", "approved", "rejected", "revoked"])
                      .nullable(),
                    hasSourceConfigWrite: z.boolean(),
                  }),
                  ownerIdentityLink: z.object({ present: z.boolean() }),
                  relayCredential: z.object({
                    present: z.boolean(),
                    resolvable: z.boolean(),
                    validUntil: z.string().nullable(),
                  }),
                  broker: z.object({
                    kind: z.enum(["control-plane", "local"]),
                    reason: z.string().nullable(),
                  }),
                })
                .openapi("BrokerTrustDiagnostics"),
            },
          },
        },
        403: {
          description: "Not a pod owner/admin, or missing scope",
          content: { "application/json": { schema: ErrorSchema } },
        },
        503: {
          description: "Diagnostics could not be read",
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c): Promise<any> => {
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
        return c.json(
          { error: "Insufficient scope: hub-protocol.read required" },
          403
        );
      }
      const userId = c.get("userId") as string;
      try {
        if (!(await isPodAdmin(userId))) {
          return c.json({ error: "Pod admin access required" }, 403);
        }
        return c.json(await readBrokerTrustDiagnostics(), 200);
      } catch (err) {
        logger.error({ err }, "broker-diagnostics: read failed");
        return c.json({ error: "Broker diagnostics could not be read" }, 503);
      }
    }
  );

  // ── GET /connectors/sync-status ───────────────────────────────────────────
  //
  // Read-only status for the ONE sync door (`services/event-sync/connection-sync.ts`),
  // per provider tool × kind × connection: phase, counts, and the failing reason
  // when there is one. Static route (no `/:id`), so ordering vs. the dynamic
  // routes below is not load-bearing, but it's kept with its sibling GETs.
  app.openapi(
    createRoute({
      method: "get",
      path: "/connectors/sync-status",
      tags: ["Connectors"],
      summary: "Sync status per provider × kind × connection",
      request: {
        query: z.object({
          provider: z.string().optional(),
          workspaceId: uuidQueryParam.optional(),
        }),
      },
      responses: {
        ...trpcErrorResponses,
        200: {
          description: "Sync status rows",
          content: {
            "application/json": {
              // Derived from `ConnectionSyncStatusSchema` (connection-sync.ts) —
              // the ONE definition of this row shape. Never hand-copy its
              // fields here: this door already shipped once without
              // `workspaceId` because a hand-copy silently omitted a field
              // the source type had.
              schema: z
                .object({ statuses: z.array(ConnectionSyncStatusSchema) })
                .openapi("ConnectorSyncStatusList"),
            },
          },
        },
        403: {
          description: "Forbidden",
          content: { "application/json": { schema: ErrorSchema } },
        },
        500: {
          description: "Failed to read sync status",
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c): Promise<any> => {
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
        return c.json(
          { error: "Insufficient scope: hub-protocol.read required" },
          403
        );
      }
      const { provider, workspaceId } = c.req.valid("query");
      try {
        const statuses = await getConnectionSyncStatus({
          provider,
          workspaceId: workspaceId ?? undefined,
          userId: c.get("userId") as string,
        });
        return c.json({ statuses }, 200);
      } catch (err) {
        // A read failure must never read as "nothing is syncing" — surface it,
        // never fall back to `{ statuses: [] }`.
        logger.error(
          { err, provider, workspaceId },
          "GET /connectors/sync-status failed"
        );
        return c.json(
          { error: err instanceof Error ? err.message : "Unknown error" },
          httpStatusForTrpcError(err)
        ) as never;
      }
    }
  );

  // ── GET /connectors/sources ───────────────────────────────────────────────
  //
  // Twin of tRPC `connectors.sources`: ONE list of the connections the caller
  // may see over the stores that mean "an outside service sends data in".
  // `whose=everyone` is pod admin only (403). A store that failed to read is
  // named in `unavailable`, never an empty list. Static route, before dynamic ones.
  app.openapi(
    createRoute({
      method: "get",
      path: "/connectors/sources",
      tags: ["Connectors"],
      summary: "One list of the caller's sources (connections × intakes)",
      request: {
        query: z.object({
          whose: z.enum(["mine", "everyone"]).optional(),
          workspaceId: uuidQueryParam.optional(),
        }),
      },
      responses: {
        ...trpcErrorResponses,
        200: {
          description: "Sources and the stores that could not be read",
          content: {
            "application/json": {
              schema: z
                .object({
                  sources: z.array(SourceRowSchema),
                  services: z.array(ServiceEntrySchema),
                  unavailable: z.array(z.enum(SOURCE_STORES)),
                })
                .openapi("ConnectorSources"),
            },
          },
        },
        403: {
          description: "Forbidden",
          content: { "application/json": { schema: ErrorSchema } },
        },
        500: {
          description: "Failed to list sources",
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c): Promise<any> => {
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
        return c.json(
          { error: "Insufficient scope: hub-protocol.read required" },
          403
        );
      }
      const { whose = "mine", workspaceId } = c.req.valid("query");
      const userId = c.get("userId") as string;
      try {
        if (whose === "everyone" && !(await isPodAdmin(userId))) {
          return c.json({ error: "Pod admin access required" }, 403);
        }
        return c.json(
          await listSources({
            userId,
            access: AccessContext.agent({ userId }),
            // A Hub door is a key: the person's GitHub logins are not its.
            signedInPerson: false,
            whose,
            ...(workspaceId ? { workspaceId } : {}),
          }),
          200
        );
      } catch (err) {
        logger.error(
          { err, whose, workspaceId },
          "GET /connectors/sources failed"
        );
        return c.json(
          { error: err instanceof Error ? err.message : "Unknown error" },
          httpStatusForTrpcError(err)
        ) as never;
      }
    }
  );

  // ── GET /connectors/sources/{sourceConfigId}/items ────────────────────────
  //
  // What ONE source brought since an agent last read it. "Last read" is
  // STATELESS: nothing is stored per reader; the first page returns
  // `readThrough`, which the agent passes back as `since` next time. `since`
  // defaults to 7 days back and is clamped to 90; `limit` 1..100 (default 50);
  // `cursor` is the previous page's `nextCursor`. Items newest first. A source
  // that is missing or not visible to the caller is 404; an item whose record
  // the caller cannot see is left out. Static `/connectors/sources` above; this
  // has a path param but a longer path, so it never shadows another door.
  app.openapi(
    createRoute({
      method: "get",
      path: "/connectors/sources/{sourceConfigId}/items",
      tags: ["Connectors"],
      summary:
        "What a source brought since you last read it (stateless: pass readThrough back as since)",
      request: {
        params: z.object({ sourceConfigId: uuidQueryParam }),
        query: z.object({
          since: z.string().datetime({ offset: true }).optional(),
          cursor: z.string().min(1).max(200).optional(),
          limit: z.coerce
            .number()
            .int()
            .min(1)
            .max(SOURCE_FEED_MAX_LIMIT)
            .optional(),
        }),
      },
      responses: {
        ...trpcErrorResponses,
        200: {
          description: "Items newest first, a cursor and what was read through",
          content: {
            "application/json": {
              schema: z
                .object({
                  items: z.array(
                    z.object({
                      entityId: z.string(),
                      title: z.string(),
                      url: z.string().nullable(),
                      profileSlug: z.string().nullable(),
                      relevanceScore: z.number().nullable(),
                      at: z.string(),
                    })
                  ),
                  nextCursor: z.string().nullable(),
                  readThrough: z.string().nullable(),
                })
                .openapi("ConnectorSourceItems"),
            },
          },
        },
        400: {
          description: "Invalid cursor",
          content: { "application/json": { schema: ErrorSchema } },
        },
        403: {
          description: "Forbidden",
          content: { "application/json": { schema: ErrorSchema } },
        },
        404: {
          description: "Source not found",
          content: { "application/json": { schema: ErrorSchema } },
        },
        500: {
          description: "Failed to read the source's items",
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c): Promise<any> => {
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
        return c.json(
          { error: "Insufficient scope: hub-protocol.read required" },
          403
        );
      }
      const { sourceConfigId } = c.req.valid("param");
      const { since, cursor, limit } = c.req.valid("query");
      try {
        const out = await readSourceItems({
          sourceConfigId,
          access: AccessContext.agent({
            userId: c.get("userId") as string,
            agentUserId: (c.get("agentUserId") as string | undefined) ?? null,
          }),
          ...(since ? { since: new Date(since) } : {}),
          ...(cursor ? { cursor } : {}),
          ...(limit ? { limit } : {}),
        });
        if (!out.ok) {
          return c.json(
            { error: out.error },
            out.reason === "not_found" ? 404 : 400
          );
        }
        const { ok: _ok, ...page } = out;
        return c.json(page, 200);
      } catch (err) {
        logger.error(
          { err, sourceConfigId },
          "GET /connectors/sources/:id/items failed"
        );
        return c.json(
          { error: err instanceof Error ? err.message : "Unknown error" },
          httpStatusForTrpcError(err)
        ) as never;
      }
    }
  );

  // ── POST /connectors/connect ──────────────────────────────────────────────
  //
  // THE single "resolve-or-start" door every thin client (Discord bot, CLI, the
  // IS connect_service tool, browser) calls instead of re-implementing the flow.
  // In one governed call it: (1) resolves the requested provider against the
  // real integration list (no provider-less generic picker — an unknown/empty
  // provider returns the pickable list so the caller can choose), (2) checks for
  // an EXISTING connection for the acting user → returns it instead of pushing a
  // fresh OAuth, (3) otherwise mints a provider-SPECIFIC OAuth session URL.
  // `onBehalfOfUserId` binds the connection to another workspace member (same
  // owner/admin gate as POST /connectors/session). Owner-kinds beyond the acting
  // user (global / entity / agent — the `authBinding` axis) are a documented
  // follow-up: they need matching execution-side resolution in brokerHandler, so
  // we don't half-wire a creation path the dispatcher can't resolve yet.
  //
  // AN AGENT OR A LIMITED KEY (permission wave, 19 Dec 2026) never starts a
  // connection: it is answered `needs_person` with a pod-admin link and the
  // provide-a-connection ask, and nothing is minted, listed or reconciled
  // (contract: `connectors/connect-needs-person.ts`). A person's own
  // credential keeps this door as described above.
  app.openapi(
    createRoute({
      method: "post",
      path: "/connectors/connect",
      tags: ["Connectors"],
      summary:
        "Resolve-or-start a connection for a provider (the unified door)",
      request: {
        body: {
          content: {
            "application/json": {
              schema: z
                .object({
                  provider: z.string().optional(),
                  workspaceId: uuidQueryParam.optional(),
                  onBehalfOfUserId: z.string().optional(),
                  // Force a fresh OAuth session even when a connection record
                  // already exists — the reconnect path for an EXPIRED/revoked
                  // token, which the record's mere existence can't detect. Without
                  // it the door short-circuits to `connected` and the stale token
                  // is never refreshed.
                  forceReauth: z.boolean().optional(),
                })
                .openapi("ConnectorConnectRequest"),
            },
          },
        },
      },
      responses: {
        ...trpcErrorResponses,
        200: {
          description:
            "Connection status: connected | setup_required | provider_required | provider_unavailable | needs_person (an agent or a limited key: the person connects it, nothing was started)",
          content: {
            "application/json": {
              schema: z
                .object({
                  status: z.enum([
                    "connected",
                    "setup_required",
                    "provider_required",
                    "provider_unavailable",
                    "needs_person",
                  ]),
                  provider: z.string().optional(),
                  displayName: z.string().optional(),
                  // provider_unavailable: WHY the pod can't offer it. `reason`
                  // separates "Nango answered, doesn't declare it" from the
                  // lookup failures, so the caller states the real cause.
                  code: z.literal("POD_PROVIDER_NOT_CONFIGURED").optional(),
                  reason: z
                    .enum([
                      "not_declared",
                      "unauthenticated",
                      "unreachable",
                      "malformed",
                      "truncated",
                    ])
                    .optional(),
                  message: z.string().optional(),
                  connectionId: z.string().optional(),
                  redirectUrl: z.string().optional(),
                  sessionToken: z.string().optional(),
                  // needs_person: where the person connects it in pod admin
                  // (null when the pod has no public URL), and the
                  // provide-a-connection ask to hand them.
                  connectUrl: z.string().nullable().optional(),
                  ask: AskSchema.optional(),
                  // Populated for provider_required: the pickable provider list.
                  providers: z
                    .array(
                      z.object({
                        id: z.string(),
                        provider: z.string(),
                        displayName: z.string().optional(),
                        connected: z.boolean(),
                      })
                    )
                    .optional(),
                  // Populated for `connected`: the verbs this connection unlocked
                  // (from the provider's family template), so the caller can show
                  // "you can now: send email, list calendar, …".
                  unlocked: z
                    .array(
                      z.object({
                        provider: z.string(),
                        displayName: z.string(),
                        skills: z.array(
                          z.object({
                            name: z.string(),
                            description: z.string().optional(),
                          })
                        ),
                      })
                    )
                    .optional(),
                })
                .openapi("ConnectorConnectResult"),
            },
          },
        },
        403: {
          description: "Forbidden",
          content: { "application/json": { schema: ErrorSchema } },
        },
        503: {
          description: "Not configured",
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c): Promise<any> => {
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
        return c.json(
          { error: "Insufficient scope: hub-protocol.write required" },
          403
        );
      }
      if (asksPerson(c)) {
        const service = connectServiceOf(c.req.valid("json").provider);
        if (!service) return c.json(CONNECT_SERVICE_REQUIRED, 400);
        const notOffered = await toolNotOfferedFor(c, service);
        if (notOffered) return c.json(notOffered, 403);
        return c.json(connectNeedsPerson(service), 200);
      }
      const resolvedBroker = await resolveBroker("nango");
      if (!resolvedBroker.ok) {
        const unavailable = brokerUnavailable(resolvedBroker);
        return c.json(unavailable.body, unavailable.status);
      }
      const connector = resolvedBroker.broker;

      const { provider, workspaceId, onBehalfOfUserId, forceReauth } =
        c.req.valid("json");

      // Resolve the acting identity. Default = the caller; an explicit
      // onBehalfOfUserId binds to another member (owner/admin-gated + the target
      // must be a workspace member). Same gate as POST /connectors/session.
      let userId = c.get("userId") as string;
      if (onBehalfOfUserId && onBehalfOfUserId !== userId) {
        const acting = await resolveActingContext(c, { workspaceId });
        if (!acting.ok) return c.json({ error: acting.error }, acting.status);
        // On-behalf-of binds to another WORKSPACE member, so a workspace is
        // required here (no pod-personal delegation).
        if (!acting.workspaceId) {
          return c.json(
            {
              error:
                "workspaceId is required to connect on behalf of another member",
            },
            400
          );
        }
        const isPrivileged = acting.role === "owner" || acting.role === "admin";
        if (!isPrivileged) {
          return c.json(
            {
              error:
                "Only a workspace owner or admin can connect on behalf of another member",
            },
            403
          );
        }
        const membership = await db.query.workspaceMembers.findFirst({
          where: and(
            eq(workspaceMembers.workspaceId, acting.workspaceId),
            eq(workspaceMembers.userId, onBehalfOfUserId)
          ),
          columns: { id: true },
        });
        if (!membership) {
          return c.json(
            { error: "onBehalfOfUserId is not a member of this workspace" },
            403
          );
        }
        userId = onBehalfOfUserId;
      }

      try {
        const [declared, listed] = await Promise.all([
          connector.listIntegrationsResult(),
          connector.listConnectionsResult(userId),
        ]);

        const wanted = (provider ?? "").trim().toLowerCase();

        // Could not find out what this pod offers, or what this user already
        // has → say THAT, naming the real cause. Minting a session against an
        // unvalidated provider (or re-OAuthing a connection we merely failed to
        // read) is what this door exists to prevent.
        if (!declared.ok || !listed.ok) {
          const reason = (
            !declared.ok
              ? declared
              : (listed as Extract<typeof listed, { ok: false }>)
          ).reason;
          const via =
            connector.mode === "cp"
              ? "its control-plane connection broker"
              : "its Nango server";
          const message =
            reason === "unauthenticated"
              ? connector.mode === "cp"
                ? `The control plane rejected this pod's broker credential, so connections can't be checked. A pod admin needs to rotate the pod's relay key.`
                : `This pod's NANGO_SECRET_KEY is not valid for its Nango environment, so its integrations can't be listed. A pod admin needs to fix the key.`
              : reason === "unreachable"
                ? `This pod cannot reach ${via}, so connections can't be checked. A pod admin needs to check that it is running and reachable.`
                : reason === "truncated"
                  ? `This pod's connection broker could not read its complete connection list, so connections can't be checked reliably right now. A pod admin needs to raise this with the control plane operator.`
                  : `This pod's connection broker returned a response that could not be read. A pod admin needs to check its version and configuration.`;
          return c.json(
            {
              status: "provider_unavailable" as const,
              ...(provider ? { provider } : {}),
              code: "POD_PROVIDER_NOT_CONFIGURED" as const,
              reason,
              message,
            },
            200
          );
        }
        const connections = listed.connections;

        const integrations = declared.integrations;

        // ── Provider resolution: match the requested term against the real
        // integration list by uniqueKey / provider / displayName (case-insensitive).
        const match = wanted
          ? integrations.find(
              (i) =>
                i.uniqueKey.toLowerCase() === wanted ||
                i.provider.toLowerCase() === wanted ||
                (i.displayName ?? "").toLowerCase() === wanted
            )
          : undefined;

        // Nango answered and declares nothing. A picker with zero entries is the
        // same dead end as an unvalidated session, so neither is offered — the
        // remedy is for a pod admin to declare the integration.
        if (integrations.length === 0) {
          return c.json(
            {
              status: "provider_unavailable" as const,
              ...(provider ? { provider } : {}),
              code: "POD_PROVIDER_NOT_CONFIGURED" as const,
              reason: "not_declared" as const,
              message: provider
                ? `This pod's Nango declares no integrations, so "${provider}" can't be connected yet. A pod admin needs to declare it in the Nango dashboard.`
                : `This pod's Nango declares no integrations yet. A pod admin needs to declare one in the Nango dashboard before anything can be connected.`,
            },
            200
          );
        }

        if (!match) {
          const connSet = new Set(connections.map((conn) => conn.provider));
          return c.json(
            {
              status: "provider_required" as const,
              // The team's choice of tools: a member is shown the offered
              // ones and the accounts they already hold.
              providers: visibleProviders(
                integrations.map((i) => ({
                  id: i.uniqueKey,
                  provider: i.provider,
                  displayName: i.displayName,
                  connected: connSet.has(i.uniqueKey),
                })),
                await readTeamTools(),
                await isPodAdmin(userId)
              ),
            },
            200
          );
        }

        // ── Already connected? Return it instead of a fresh OAuth — UNLESS the
        // caller forces a reconnect (expired/revoked token: the record exists but
        // its credential is dead, which only forcing a fresh OAuth session fixes).
        const existing = connections.find(
          (conn) => conn.provider === match.uniqueKey
        );
        if (existing && !forceReauth) {
          // Self-completing door: the moment a connection is confirmed,
          // materialize its provider tool + apply the family template (verbs +
          // skills + grants). Idempotent — safe to re-run on every poll. This is
          // what lets a CLI/agent connect (no browser) arrive fully wired, and
          // surfaces what the connection unlocked. Best-effort: a materialize
          // failure must not break the "you're connected" signal.
          let unlocked: Awaited<
            ReturnType<typeof materializeConnectorTools>
          >["unlocked"] = [];
          try {
            const ctx = await createHubProtocolCallerContext(
              userId,
              c.get("scopes") as string[],
              null
            );
            const result = await materializeConnectorTools(ctx, connector);
            unlocked = result.unlocked.filter(
              (u) => u.provider === match.uniqueKey
            );
            // Mirror the connection into the registry → its first sync.
            await reconcileLiveConnections(userId, connections);
          } catch (matErr) {
            logger.warn(
              { err: matErr, provider: match.uniqueKey },
              "connect: tool materialization failed (connection still valid)"
            );
          }
          return c.json(
            {
              status: "connected" as const,
              provider: match.uniqueKey,
              displayName: match.displayName,
              connectionId: existing.connectionId,
              unlocked,
            },
            200
          );
        }

        // A forced reconnect replaces the one account it can name: the only
        // one of this provider, or the only dead one. Otherwise it adds.
        const accounts = connections.filter(
          (conn) => conn.provider === match.uniqueKey
        );
        const dead = accounts.filter((conn) => conn.hasError);
        const reconnecting = !forceReauth
          ? undefined
          : accounts.length === 1
            ? accounts[0]
            : dead.length === 1
              ? dead[0]
              : undefined;

        // ── Not connected → provider-specific OAuth session.
        // Nango can LIST an integration and still REJECT it at session time (a
        // declared-but-incomplete config), which pre-validation cannot catch —
        // so the throw is mapped here rather than escaping as a vendor 500.
        // The team's choice of tools: a member starts a NEW connection only
        // to an offered tool. Replacing an account they already hold, and an
        // owner or admin, are never refused.
        if (!reconnecting) {
          const notOffered = await teamToolRefusal(userId, match.uniqueKey);
          if (notOffered) return c.json(notOffered, 403);
        }
        let session;
        try {
          session = await connector.createSession(
            userId,
            match.uniqueKey,
            workspaceId ?? ""
          );
        } catch (sessErr) {
          if (sessErr instanceof BrokerRefusalError) {
            return c.json({ error: sessErr.message }, 403);
          }
          logger.warn(
            { err: sessErr, provider: match.uniqueKey, userId },
            "connect: Nango rejected a declared integration at session time"
          );
          return c.json(
            {
              status: "provider_unavailable" as const,
              provider: match.uniqueKey,
              displayName: match.displayName,
              code: "POD_PROVIDER_NOT_CONFIGURED" as const,
              reason: "malformed" as const,
              message: `"${match.displayName}" is declared on this pod's Nango but looks incomplete, so it can't be connected yet. A pod admin needs to finish configuring it in the Nango dashboard.`,
            },
            200
          );
        }
        if (reconnecting) {
          await reconcileLiveConnections(userId, connections);
          await requestConnectionReplacement(
            userId,
            reconnecting.connectionId,
            connections
          );
        } else {
          await cancelConnectionReplacements(userId, match.uniqueKey);
        }
        return c.json(
          {
            status: "setup_required" as const,
            provider: match.uniqueKey,
            displayName: match.displayName,
            redirectUrl: session.redirectUrl,
            sessionToken: session.sessionToken,
          },
          200
        );
      } catch (err) {
        logger.error(
          { err, provider, userId },
          "POST /connectors/connect failed"
        );
        return c.json(
          { error: err instanceof Error ? err.message : "Unknown error" },
          httpStatusForTrpcError(err)
        ) as never;
      }
    }
  );

  // ── POST /connectors/session ──────────────────────────────────────────────
  // An agent or a limited key is answered `needs_person`, as at
  // /connectors/connect: no OAuth session is minted for it.
  app.openapi(
    createRoute({
      method: "post",
      path: "/connectors/session",
      tags: ["Connectors"],
      summary: "Get an OAuth session URL for a specific provider",
      request: {
        body: {
          content: {
            "application/json": {
              schema: z
                .object({
                  providerId: z.string().optional(),
                  workspaceId: uuidQueryParam.optional(),
                  /**
                   * Optional: bind the resulting Nango connection to ANOTHER
                   * workspace member instead of the caller (the operator). Used
                   * by the Discord bridge so a linked teammate's `/connect`
                   * creates a connection owned by THEM. SECURITY-GATED: allowed
                   * only when the caller is owner/admin of the workspace OR is
                   * the same user; AND the target must be a workspace member.
                   */
                  onBehalfOfUserId: z.string().optional(),
                })
                .openapi("ConnectorSessionRequest"),
            },
          },
        },
      },
      responses: {
        ...trpcErrorResponses,
        200: {
          description:
            "Session URL; for an agent or a limited key, needs_person (the person connects it, nothing was started)",
          content: {
            "application/json": {
              schema: z.union([
                z
                  .object({
                    redirectUrl: z.string(),
                    sessionToken: z.string(),
                  })
                  .openapi("ConnectorSessionResult"),
                ConnectNeedsPersonSchema,
              ]),
            },
          },
        },
        500: {
          description: "Internal error",
          content: { "application/json": { schema: ErrorSchema } },
        },
        503: {
          description: "Not configured",
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c): Promise<any> => {
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
        return c.json(
          { error: "Insufficient scope: hub-protocol.write required" },
          403
        );
      }
      if (asksPerson(c)) {
        const service = connectServiceOf(c.req.valid("json").providerId);
        if (!service) return c.json(CONNECT_SERVICE_REQUIRED, 400);
        const notOffered = await toolNotOfferedFor(c, service);
        if (notOffered) return c.json(notOffered, 403);
        return c.json(connectNeedsPerson(service), 200);
      }
      const resolvedBroker = await resolveBroker("nango");
      if (!resolvedBroker.ok) {
        const unavailable = brokerUnavailable(resolvedBroker);
        return c.json(unavailable.body, unavailable.status);
      }
      const connector = resolvedBroker.broker;
      const callerUserId = c.get("userId") as string;
      const { providerId, workspaceId, onBehalfOfUserId } = c.req.valid("json");

      // Resolve WHO the connection binds to — USER-scoped, not pod-scoped.
      // A connection belongs to the person, available on all their pods.
      // Default = the caller (operator for the bridge key).
      let userId = callerUserId;
      if (onBehalfOfUserId && onBehalfOfUserId !== callerUserId) {
        // ── SECURITY GATE (mirrors discord-identity.ts's link gate) ──────────
        const acting = await resolveActingContext(c, { workspaceId });
        if (!acting.ok) return c.json({ error: acting.error }, acting.status);
        // On-behalf-of binds to another WORKSPACE member, so a workspace is
        // required here (no pod-personal delegation).
        if (!acting.workspaceId) {
          return c.json(
            {
              error:
                "workspaceId is required to create a connection on behalf of another member",
            },
            400
          );
        }
        const isPrivileged = acting.role === "owner" || acting.role === "admin";
        const isSelf = onBehalfOfUserId === acting.userId;
        if (!isPrivileged && !isSelf) {
          logger.warn(
            {
              callerUserId: acting.userId,
              workspaceId: acting.workspaceId,
              role: acting.role,
              onBehalfOfUserId,
            },
            "POST /connectors/session rejected: not owner/admin and not self"
          );
          return c.json(
            {
              error:
                "Only a workspace owner or admin can create a connection on behalf of another member",
            },
            403
          );
        }
        const membership = await db.query.workspaceMembers.findFirst({
          where: and(
            eq(workspaceMembers.workspaceId, acting.workspaceId),
            eq(workspaceMembers.userId, onBehalfOfUserId)
          ),
          columns: { id: true },
        });
        if (!membership) {
          return c.json(
            { error: "onBehalfOfUserId is not a member of this workspace" },
            403
          );
        }
        userId = onBehalfOfUserId;
      }

      // No CP gateway here — the CP returns {token, connectLink, nangoHost}, not redirectUrl.

      // Pre-validate against what Nango actually declares. Falling back to the
      // generic picker is only correct when Nango ANSWERED and doesn't declare
      // the provider; a failed lookup must not be read as "doesn't exist".
      let effectiveProvider = providerId ?? "*";
      if (effectiveProvider !== "*") {
        const declared = await connector.listIntegrationsResult();
        if (declared.ok) {
          const exists = declared.integrations.some(
            (i) => i.uniqueKey === effectiveProvider
          );
          if (!exists) effectiveProvider = "*";
        }
      }

      // The team's choice of tools (see POST /connectors/connect).
      const notOffered = await teamToolRefusal(userId, effectiveProvider);
      if (notOffered) return c.json(notOffered, 403);

      let session;
      try {
        session = await connector.createSession(
          userId,
          effectiveProvider,
          workspaceId ?? ""
        );
      } catch (err) {
        if (err instanceof BrokerRefusalError) {
          return c.json({ error: err.message }, 403);
        }
        logger.error({ err, providerId }, "POST /connectors/session failed");
        return c.json(
          {
            error:
              "Could not start a connection session with this pod's Nango. A pod admin needs to check that the integration is fully configured.",
          },
          httpStatusForTrpcError(err)
        ) as never;
      }
      await cancelConnectionReplacements(
        userId,
        effectiveProvider === "*" ? undefined : effectiveProvider
      );
      return c.json(
        {
          redirectUrl: session.redirectUrl,
          sessionToken: session.sessionToken,
        },
        200
      );
    }
  );

  // ── DELETE /connectors/connections/:connectionId ──────────────────────────
  app.openapi(
    createRoute({
      method: "delete",
      path: "/connectors/connections/{connectionId}",
      tags: ["Connectors"],
      summary: "Disconnect a specific connection",
      request: {
        params: z.object({ connectionId: z.string() }),
      },
      responses: {
        ...trpcErrorResponses,
        200: {
          description: "Connection revoked",
          content: {
            "application/json": {
              schema: z
                .object({ success: z.boolean() })
                .openapi("RevokeConnectionResult"),
            },
          },
        },
        202: DISCONNECT_PROPOSED,
        500: {
          description: "Internal error",
          content: { "application/json": { schema: ErrorSchema } },
        },
        503: {
          description: "Not configured",
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c): Promise<any> => {
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
        return c.json(
          { error: "Insufficient scope: hub-protocol.write required" },
          403
        );
      }
      return disconnectAnswer(c, c.req.valid("param").connectionId);
    }
  );

  // ── POST /connectors/disconnect ───────────────────────────────────────────
  app.openapi(
    createRoute({
      method: "post",
      path: "/connectors/disconnect",
      tags: ["Connectors"],
      summary:
        "Disconnect a connection by connectionId (POST alternative to DELETE)",
      request: {
        body: {
          content: {
            "application/json": {
              schema: z
                .object({
                  connectionId: z.string(),
                  provider: z.string().optional(),
                })
                .openapi("DisconnectRequest"),
            },
          },
        },
      },
      responses: {
        ...trpcErrorResponses,
        200: {
          description: "Connection revoked",
          content: {
            "application/json": {
              schema: z
                .object({ success: z.boolean() })
                .openapi("DisconnectResult"),
            },
          },
        },
        202: DISCONNECT_PROPOSED,
        500: {
          description: "Internal error",
          content: { "application/json": { schema: ErrorSchema } },
        },
        503: {
          description: "Not configured",
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c): Promise<any> => {
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
        return c.json(
          { error: "Insufficient scope: hub-protocol.write required" },
          403
        );
      }
      return disconnectAnswer(c, c.req.valid("json").connectionId);
    }
  );

  // NOTE (W3b): the POST /connectors/actions route (Nango named-action 3rd path,
  // backed by the retired `triggerConnectorAction`) was REMOVED. The agnostic
  // POST /connectors/tool-execute door (backed by `triggerProviderAction`, which
  // dispatches Nango via `proxyRequest`) is the ONE governed external-action
  // endpoint.

  // ── GET /connectors/connections/{provider} ──────────────────────────────
  //
  // Lists the authenticated user's connections for a specific Nango provider.
  // Registered AFTER the DELETE /connections/{connectionId} route — Hono
  // distinguishes by HTTP method so there is no route conflict.
  app.openapi(
    createRoute({
      method: "get",
      path: "/connectors/connections/{provider}",
      tags: ["Connectors"],
      summary:
        "List the authenticated user's connections for a specific provider",
      request: {
        params: z.object({ provider: z.string() }),
      },
      responses: {
        ...trpcErrorResponses,
        200: {
          description: "Connection list",
          content: {
            "application/json": {
              schema: z
                .object({
                  connections: z.array(
                    z.object({
                      connectionId: z.string(),
                      provider: z.string(),
                      createdAt: z.string().nullable(),
                    })
                  ),
                })
                .openapi("ConnectorProviderConnections"),
            },
          },
        },
        403: {
          description: "Forbidden",
          content: { "application/json": { schema: ErrorSchema } },
        },
        503: {
          description: "Nango not configured",
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c): Promise<any> => {
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
        return c.json(
          { error: "Insufficient scope: hub-protocol.read required" },
          403
        );
      }

      const resolvedBroker = await resolveBroker("nango");
      if (!resolvedBroker.ok) {
        const unavailable = brokerUnavailable(resolvedBroker);
        return c.json(unavailable.body, unavailable.status);
      }

      const userId = c.get("userId") as string;
      const { provider } = c.req.valid("param");

      try {
        const listed =
          await resolvedBroker.broker.listConnectionsResult(userId);
        if (!listed.ok) {
          return c.json(
            {
              error: `Could not list connections (${listed.reason}): ${listed.error}`,
            },
            503
          );
        }
        const filtered = listed.connections.filter(
          (c) => c.provider === provider
        );
        return c.json(
          {
            connections: filtered.map((conn) => ({
              connectionId: conn.connectionId,
              provider: conn.provider,
              createdAt: conn.createdAt?.toISOString() ?? null,
            })),
          },
          200
        );
      } catch (err) {
        logger.error(
          { err, userId, provider },
          "GET /connectors/connections/:provider failed"
        );
        return c.json(
          { error: err instanceof Error ? err.message : "Unknown error" },
          httpStatusForTrpcError(err)
        ) as never;
      }
    }
  );

  // ── POST /connectors/tool-execute ───────────────────────────────────────
  //
  // Agnostic connector execution endpoint. Thin HTTP door over the shared
  // `triggerProviderAction()` dispatcher in connectors/external-dispatch.ts.
  // The SAME dispatcher backs the proposals.ts `provider.action` executor, so
  // the human/AI-bridge REST path and the proposal-approval path run identical
  // connector code (one impl, two doors — like sendExternalMessage).
  // Supported provider schemes:
  //   - nango:// → resolved via Nango proxy with Connection-Id + Provider-Config-Key
  //   - vault:// → credential resolved + downstream request executed via the vault handler
  app.openapi(
    createRoute({
      method: "post",
      path: "/connectors/tool-execute",
      tags: ["Connectors"],
      summary: "Execute a provider tool (agnostic connector execution)",
      request: {
        body: {
          content: {
            "application/json": {
              schema: z
                .object({
                  /** Provider reference (e.g. "nango://gmail", "vault://secret-id"). */
                  provider: z.string(),
                  /** HTTP method for the downstream request (GET, POST, PUT, DELETE, etc.). */
                  method: z.string(),
                  /** Path after the proxy root (e.g. "/gmail/v1/messages/send"). */
                  path: z.string().max(PROVIDER_PATH_MAX_CHARS),
                  /** Optional request body for POST/PUT/PATCH. */
                  body: z.record(z.string(), z.unknown()).optional(),
                  /** Optional hint to pick a specific account when multiple connections exist. */
                  accountHint: z.string().optional(),
                  /**
                   * Optional per-call proxy base-URL override (Nango
                   * `Base-Url-Override`). Lets one connection reach multiple API
                   * hosts — e.g. a `google` connection uses gmail.googleapis.com
                   * for Gmail but the provider default for Calendar/Drive.
                   */
                  baseUrlOverride: z.string().optional(),
                  /**
                   * Optional static custom request headers merged into the
                   * outbound request (e.g. Cal.com's `cal-api-version`). Spread
                   * FIRST in the dispatcher so auth + structural headers win.
                   */
                  headers: z.record(z.string(), z.string()).optional(),
                  /**
                   * Optional acting workspace — routes a `propose` verdict's
                   * review proposal to the right workspace and scopes the gate.
                   */
                  workspaceId: uuidQueryParam.optional(),
                  /**
                   * Optional AI-agent identity. Verified to be a real agent user
                   * before it's trusted; threaded to the capability-execution
                   * gate so an agent run routes to `propose`, not auto-run.
                   */
                  agentUserId: z.string().optional(),
                  /**
                   * Optional focus-session id of the agent turn that produced
                   * this call. Threaded straight through to
                   * `triggerProviderAction` → the capability gate, so a
                   * `capability/run` proposal lands with `proposals.session_id`
                   * set (migration 0119's column) instead of NULL. Absent =
                   * non-session agent activity; the column stays NULL.
                   */
                  sessionId: z.string().optional(),
                })
                .openapi("ToolExecuteRequest"),
            },
          },
        },
      },
      responses: {
        ...trpcErrorResponses,
        200: {
          description: "Execution result",
          content: {
            "application/json": {
              schema: z
                .object({
                  status: z.number(),
                  headers: z.record(z.string(), z.string()).optional(),
                  body: z.unknown(),
                })
                .openapi("ToolExecuteResult"),
            },
          },
        },
        202: {
          description:
            "Execution requires human approval — a reviewable proposal was created instead of running.",
          content: {
            "application/json": {
              schema: z
                .object({
                  proposed: z.literal(true),
                  proposalId: z.string(),
                })
                .openapi("ToolExecuteProposed"),
            },
          },
        },
        400: {
          description: "Bad request",
          content: { "application/json": { schema: ErrorSchema } },
        },
        403: {
          description: "Forbidden",
          content: { "application/json": { schema: ErrorSchema } },
        },
        404: {
          description: "Tool or connection not found",
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c): Promise<any> => {
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
        return c.json(
          { error: "Insufficient scope: hub-protocol.write required" },
          403
        );
      }

      const userId = c.get("userId") as string;
      const {
        provider,
        method,
        path,
        body,
        accountHint,
        baseUrlOverride,
        headers,
        workspaceId,
        agentUserId,
        sessionId,
      } = c.req.valid("json");

      // An outward call: every key is bounded by its grant, before any branch.
      const denial = await grantWriteDenial({
        subjectType: "capability",
        action: "run",
        workspaceId: workspaceId ?? null,
      });
      if (denial) return c.json({ error: denial }, 403);

      // The AUTHENTICATED agent governs; a body id may only attribute a key
      // that is not itself an agent, and is verified to be a real agent user
      // the caller may act as (never silently downgraded to operator — that
      // would let a caller fake operator trust by passing garbage).
      let resolvedAgentUserId = c.get("agentUserId") as string | undefined;
      if (agentUserId && !resolvedAgentUserId) {
        const actor = await resolveActorId(agentUserId, userId);
        if ("error" in actor) {
          return c.json({ error: actor.error }, 403);
        }
        resolvedAgentUserId = agentUserId;
      }

      try {
        // ONE impl, two doors: the same dispatcher the proposals.ts
        // `provider.action` executor calls. No inline proxy logic here. The
        // capability-execution gate lives INSIDE triggerProviderAction, so this
        // door is now governed identically to the proposal door.
        const result = await triggerProviderAction({
          userId,
          provider,
          method,
          path,
          body,
          accountHint,
          baseUrlOverride,
          headers,
          workspaceId,
          agentUserId: resolvedAgentUserId,
          // Session provenance resolution mirrors the canonical proposals door
          // (`proposals.ts`): the body's, when it is the caller's, else the
          // VERIFIED `X-Session-Id`, else null. Null is the correct value for
          // non-session agent activity — nothing is synthesised.
          sessionId: (await sessionOfWrite(c, sessionId)) ?? null,
        });

        // Gate routed to a reviewable proposal instead of executing.
        if (result.proposed) {
          return c.json(
            { proposed: true as const, proposalId: result.proposalId! },
            202
          );
        }

        if (result.success) {
          return c.json(
            {
              status: result.status,
              headers: result.headers,
              body: result.body,
            },
            200
          );
        }

        // Map the structured failure onto the endpoint's response codes
        // (400 / 404 / 503). P1: carry the dispatcher's failure classification
        // (errorClass/providerRef, stamped at external-dispatch's single exit)
        // in the body so an in-skill callProvider failure can surface the
        // recovery chip — HubApiError.body preserves these across the IS hop.
        const code =
          result.status === 404 ? 404 : result.status === 503 ? 503 : 400;
        return c.json(
          {
            error: result.error ?? "Unknown error",
            ...(result.errorClass ? { errorClass: result.errorClass } : {}),
            ...(result.providerRef ? { providerRef: result.providerRef } : {}),
            // An agent refused on a not-enabled tool: the enable request it filed.
            ...(result.enableProposal
              ? { enableProposal: result.enableProposal }
              : {}),
          },
          code
        );
      } catch (err) {
        logger.error(
          { err, userId, provider, method, path },
          "POST /connectors/tool-execute failed"
        );
        return c.json(
          { error: err instanceof Error ? err.message : "Unknown error" },
          httpStatusForTrpcError(err)
        ) as never;
      }
    }
  );
}
