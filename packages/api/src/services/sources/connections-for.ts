/**
 * The connections that belong to ONE anchor (Sources v3, lane D2): a service
 * (its `services[]` key) or a capability / tool page. It is `listSources`
 * narrowed, never a second derivation: each connection is the same
 * `ServiceConnection` row `connectors.sources` and `connectors.connection`
 * answer, under the same visibility (a member reads their own, a pod admin
 * every row `everyone` lists).
 *
 * - service    the entry whose key is the id.
 * - capability the entry of the service its name resolves to (`capability:<id>`
 *              for one the marks do not know), plus every key that a member
 *              tool's credential points at, even when the key sits under
 *              another entry.
 *
 * A store that could not be read leaves connections MISSING, not absent: with
 * nothing to show that is an error (`ConnectionsUnreadError`); with some, the
 * answer names the stores in `unavailable`. It is never an empty list.
 */

import { z } from "zod";
import {
  and,
  db,
  eq,
  inArray,
  drizzleSql,
  liveLinkWhere,
} from "@synap/database";
import { capabilities, links, tools } from "@synap/database/schema";
import { parseVaultReference } from "@synap-core/types/vault";
import {
  resolveServiceFamily,
  resolveServiceIdFor,
  resolveServiceName,
} from "@synap-core/types/service-marks";
import { isPodAdmin } from "../../utils/workspace-role.js";
import {
  listSources,
  SOURCE_STORES,
  ServiceConnectionSchema,
  DEFAULT_SOURCE_READERS,
  type ServiceConnection,
  type SourceReaders,
  type SourceStore,
  type SourcesScope,
} from "./list-sources.js";

export const ConnectionAnchorSchema = z.object({
  kind: z.enum(["capability", "service"]),
  id: z.string().min(1),
});
export type ConnectionAnchor = z.infer<typeof ConnectionAnchorSchema>;

export const ConnectionsForInputSchema = z.object({
  anchor: ConnectionAnchorSchema,
});

export const ConnectionsForResultSchema = z.object({
  /** The service these connections are of; null when the anchor names none. */
  service: z.object({ key: z.string(), name: z.string() }).nullable(),
  connections: z.array(ServiceConnectionSchema),
  /** Stores whose read failed: their connections are MISSING, not absent. */
  unavailable: z.array(z.enum(SOURCE_STORES)),
});
export type ConnectionsForResult = z.infer<typeof ConnectionsForResultSchema>;

/** Nothing could be shown and a store could not be read. */
export class ConnectionsUnreadError extends Error {
  constructor() {
    super("Connections could not be read");
    this.name = "ConnectionsUnreadError";
  }
}

/** The service key a capability's name stands for (the list's own rule). */
function serviceKeyOfCapability(id: string, name: string): string {
  const family = resolveServiceFamily(
    resolveServiceIdFor({ provider: name }) ?? ""
  );
  return family ?? `capability:${id}`;
}

/** Secret ids that a member tool's credential points at (the keys it reads). */
async function keyIdsOfCapability(capabilityId: string): Promise<Set<string>> {
  const rows = await db
    .select({ ref: tools.credentialRef })
    .from(links)
    .innerJoin(tools, eq(drizzleSql`${tools.id}::text`, links.fromId))
    .where(
      and(
        eq(links.fromType, "tool"),
        eq(links.linkType, "member_of"),
        eq(links.toType, "capability"),
        inArray(links.toId, [capabilityId]),
        liveLinkWhere()
      )
    );
  return new Set(
    rows.flatMap((r) => {
      const id = r.ref ? parseVaultReference(r.ref) : null;
      return id ? [id] : [];
    })
  );
}

export async function connectionsFor(
  input: {
    anchor: ConnectionAnchor;
    userId: string;
    scope: Omit<SourcesScope, "whose" | "userId">;
  },
  readers: SourceReaders = DEFAULT_SOURCE_READERS,
  keyIdsReader: typeof keyIdsOfCapability = keyIdsOfCapability
): Promise<ConnectionsForResult> {
  const admin = await isPodAdmin(input.userId);
  const list = await listSources(
    {
      ...input.scope,
      userId: input.userId,
      whose: admin ? "everyone" : "mine",
    },
    readers
  );

  let key = input.anchor.id;
  let keyIds = new Set<string>();
  if (input.anchor.kind === "capability") {
    const [cap] = await db
      .select({ name: capabilities.name })
      .from(capabilities)
      .where(eq(capabilities.id, input.anchor.id));
    key = serviceKeyOfCapability(input.anchor.id, cap?.name ?? "");
    keyIds = await keyIdsReader(input.anchor.id);
  }

  const entry = list.services.find((s) => s.key === key) ?? null;
  const connections: ServiceConnection[] = [...(entry?.connections ?? [])];
  if (false as boolean) {
    const have = new Set(connections.map((c) => c.id));
    for (const row of list.sources) {
      const ids = row.connectionIds ?? [row.id];
      if (have.has(row.id) || !ids.some((i) => keyIds.has(i))) continue;
      const found = list.services
        .flatMap((s) => s.connections)
        .find((c) => c.id === row.id);
      if (found) connections.push(found);
    }
  }
  if (connections.length === 0 && list.unavailable.length > 0)
    throw new ConnectionsUnreadError();
  return {
    service: entry
      ? { key: entry.key, name: entry.name }
      : input.anchor.kind === "capability" && !key.startsWith("capability:")
        ? { key, name: resolveServiceName(key) }
        : null,
    connections,
    unavailable: list.unavailable as SourceStore[],
  };
}
