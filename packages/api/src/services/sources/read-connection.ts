/**
 * ONE connection, read once (Sources v3, lane D1): the row `listSources`
 * already builds for it (never a parallel derivation), what uses it, which
 * moves apply to it, and when it was last used. Account, key, webhook and feed
 * all answer the same shape, so one page and one card draw any of them.
 *
 * - Access is the list's own: a member reads their own rows, a pod admin
 *   every row `everyone` lists. Anything else is NOT FOUND, never "forbidden":
 *   another member's connection does not exist for this reader.
 * - `usedBy` is its own read. When it fails the section says `unavailable`;
 *   it is never an empty list (an empty result and a failed read differ).
 * - `actions` say which moves the caller may make; the doors that perform
 *   them already exist (disconnect, removeKeySource, webhook rotate/toggle,
 *   code-host disconnect, source config delete) and are not repeated here.
 */

import {
  and,
  db,
  eq,
  inArray,
  isNull,
  isNotNull,
  drizzleSql,
  liveLinkWhere,
} from "@synap/database";
import {
  capabilities,
  links,
  secrets,
  tools,
  webhookSubscriptions,
  type InboundSourceService,
} from "@synap/database/schema";
import { makeVaultReference } from "@synap-core/types/vault";
import { isPodAdmin } from "../../utils/workspace-role.js";
import {
  listSources,
  type ServiceConnection,
  type SourcesScope,
  type SourceReaders,
  DEFAULT_SOURCE_READERS,
} from "./list-sources.js";

export const CONNECTION_ACTIONS = [
  "reconnect",
  "disconnect",
  "rotate",
  "remove",
  "pause",
  "resume",
  "refresh",
  "adopt",
] as const;
export type ConnectionAction = (typeof CONNECTION_ACTIONS)[number];

export interface UsedByItem {
  id: string;
  name: string;
  kind: "tool" | "capability";
}

export type UsedBy =
  { status: "ok"; items: UsedByItem[] } | { status: "unavailable" };

export interface ConnectionRead {
  connection: ServiceConnection;
  /** Every registry id merged into this connection (its sync rows are keyed by any). */
  connectionIds: string[];
  /**
   * What `connectors.disconnect` takes: the broker's connection id, never the
   * registry row id. Its owner only; null for anything else.
   */
  disconnectId: string | null;
  /** The service step of a breadcrumb: its key and name. */
  service: { key: string; name: string };
  usedBy: UsedBy;
  actions: ConnectionAction[];
  /**
   * The service an events hook was marked as (`github`: its deliveries become
   * typed facts); null = a plain hook, or not a hook.
   */
  inboundService: InboundSourceService | null;
  /** When it was last used (a key read, or the latest arrival); null = never / not kept. */
  lastUsedAt: string | null;
}

export class ConnectionNotFoundError extends Error {
  constructor() {
    super("Connection not found");
    this.name = "ConnectionNotFoundError";
  }
}

/** A store could not be read, so absence proves nothing. */
export class ConnectionUnreadError extends Error {
  constructor() {
    super("Connections could not be read");
    this.name = "ConnectionUnreadError";
  }
}

/** The moves that apply to a connection, from its kind, state and the caller's rights. */
export function actionsOf(
  c: Pick<ServiceConnection, "kind" | "store" | "state" | "ownerUserId">,
  callerId: string,
  admin: boolean,
  inboundService: InboundSourceService | null = null
): ConnectionAction[] {
  const owner = c.ownerUserId === callerId;
  const broken = c.state === "needs_you" || c.state === "failing";
  switch (c.kind) {
    case "account":
      if (!owner) return [];
      return [
        ...(broken ? (["reconnect"] as const) : []),
        ...(c.state === "live" && c.store === "connection"
          ? (["refresh"] as const)
          : []),
        // A source's own sync is paused by its owner: the account kinds that
        // sync, which a person's `connectors.setPaused` reaches.
        ...(c.store === "connection"
          ? c.state === "paused"
            ? (["resume"] as const)
            : c.state === "live"
              ? (["pause"] as const)
              : []
          : []),
        "disconnect",
      ];
    case "key":
      return owner || admin ? ["remove"] : [];
    case "webhook":
      // A tool's own webhook address lives on its tool's page.
      if (c.store !== "webhook_subscription" || !admin) return [];
      return [
        // Only a hook no service has claimed can be adopted as one.
        ...(inboundService === null ? (["adopt"] as const) : []),
        "rotate",
        c.state === "paused" ? "resume" : "pause",
        "remove",
      ];
    case "feed":
      return owner || admin ? ["remove"] : [];
  }
}

export async function readUsedBy(
  c: ServiceConnection,
  ids: string[]
): Promise<{
  usedBy: UsedBy;
  lastUsedAt: string | null;
}> {
  if (c.store !== "connection")
    return { usedBy: { status: "ok", items: [] }, lastUsedAt: null };
  const rows = await db
    .select({
      capabilityId: secrets.capabilityId,
      lastAccessedAt: secrets.lastAccessedAt,
    })
    .from(secrets)
    .where(and(inArray(secrets.id, ids), isNull(secrets.deletedAt)));
  const capabilityIds = [
    ...new Set(rows.flatMap((r) => (r.capabilityId ? [r.capabilityId] : []))),
  ];
  const last = rows
    .map((r) => r.lastAccessedAt)
    .filter((d): d is Date => !!d)
    .sort((a, b) => b.getTime() - a.getTime())[0];
  const items: UsedByItem[] = [];
  if (capabilityIds.length > 0) {
    const caps = await db
      .select({ id: capabilities.id, name: capabilities.name })
      .from(capabilities)
      .where(inArray(capabilities.id, capabilityIds));
    for (const cap of caps)
      items.push({ id: cap.id, name: cap.name, kind: "capability" });
  }
  // A key is read by the tools whose credential points at it; an account,
  // by the tools of its capability.
  const byKey =
    c.kind === "key"
      ? await db
          .select({ id: tools.id, name: tools.name })
          .from(tools)
          .where(
            inArray(
              tools.credentialRef,
              ids.map((i) => makeVaultReference(i))
            )
          )
      : capabilityIds.length === 0
        ? []
        : await db
            .select({ id: tools.id, name: tools.name })
            .from(links)
            .innerJoin(tools, eq(drizzleSql`${tools.id}::text`, links.fromId))
            .where(
              and(
                eq(links.fromType, "tool"),
                eq(links.linkType, "member_of"),
                eq(links.toType, "capability"),
                inArray(links.toId, capabilityIds),
                liveLinkWhere()
              )
            );
  for (const t of byKey) items.push({ id: t.id, name: t.name, kind: "tool" });
  return {
    usedBy: { status: "ok", items },
    lastUsedAt: last ? last.toISOString() : null,
  };
}

export async function readConnection(
  input: {
    id: string;
    userId: string;
    scope: Omit<SourcesScope, "whose" | "userId">;
  },
  readers: SourceReaders = DEFAULT_SOURCE_READERS,
  usedByReader: typeof readUsedBy = readUsedBy
): Promise<ConnectionRead> {
  const admin = await isPodAdmin(input.userId);
  const list = await listSources(
    {
      ...input.scope,
      userId: input.userId,
      whose: admin ? "everyone" : "mine",
    },
    readers
  );
  const row = list.sources.find(
    (s) => s.id === input.id || s.connectionIds?.includes(input.id)
  );
  const id = row?.id ?? input.id;
  for (const service of list.services) {
    const connection = service.connections.find((c) => c.id === id);
    if (!connection) continue;
    const ids = row?.connectionIds ?? [connection.id];
    let usedBy: UsedBy;
    let lastUsedAt: string | null = null;
    try {
      ({ usedBy, lastUsedAt } = await usedByReader(connection, ids));
    } catch {
      usedBy = { status: "unavailable" };
    }
    let inboundService: InboundSourceService | null = null;
    if (connection.store === "webhook_subscription") {
      const [hook] = await db
        .select({ service: webhookSubscriptions.service })
        .from(webhookSubscriptions)
        .where(eq(webhookSubscriptions.id, connection.id))
        .limit(1);
      inboundService = hook?.service ?? null;
    }
    const arrival =
      connection.intakes
        .map((i) => i.lastArrivalAt)
        .filter((a): a is string => !!a)
        .sort()
        .at(-1) ?? null;
    let disconnectId: string | null = null;
    if (connection.store === "connection" && connection.ownedByCaller) {
      const [own] = await db
        .select({ accountHint: secrets.accountHint })
        .from(secrets)
        .where(
          and(
            inArray(secrets.id, ids),
            eq(secrets.userId, input.userId),
            isNotNull(secrets.accountHint),
            isNull(secrets.deletedAt)
          )
        )
        .limit(1);
      disconnectId = own?.accountHint ?? null;
    }
    return {
      connection,
      connectionIds: ids,
      disconnectId,
      service: { key: service.key, name: service.name },
      usedBy,
      actions: actionsOf(connection, input.userId, admin, inboundService),
      inboundService,
      lastUsedAt: lastUsedAt ?? arrival,
    };
  }
  if (list.unavailable.length > 0) throw new ConnectionUnreadError();
  throw new ConnectionNotFoundError();
}
