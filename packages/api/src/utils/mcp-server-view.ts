/**
 * What of a connected tool server's settings leaves the pod: every door that
 * answers with one (`mcpServers.*`, `workspaces.getMcpServers`) goes through
 * here. Its address, its command and its environment may all hold a key.
 *
 *   may not manage it   its name and state, nothing it is started with;
 *   may manage it       its settings, but the environment's values: no page
 *                       needs them back (`keptEnv` puts them back on a save).
 */
import type { mcpServers } from "@synap/database/schema";

/** In place of each environment value. */
export const MASKED_ENV_VALUE = "••••";

type Env = Record<string, string> | null | undefined;

export const maskedEnv = (env: Env): Record<string, string> =>
  Object.fromEntries(Object.keys(env ?? {}).map((k) => [k, MASKED_ENV_VALUE]));

/** One `mcp_servers` row. */
type Server = typeof mcpServers.$inferSelect;

/**
 * One row as this caller reads it. For who may not manage it the answer is
 * written out field by field: a column added later does not compile until
 * somebody says here whether every member reads it.
 */
export function mcpServerFor(row: Server, manages: boolean): Server {
  if (manages) return { ...row, env: maskedEnv(row.env) };
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    slug: row.slug,
    name: row.name,
    description: row.description,
    transport: row.transport,
    enabled: row.enabled,
    approved: row.approved,
    status: row.status,
    lastPingAt: row.lastPingAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    // Its settings, and what they may show through.
    command: null,
    args: [],
    url: null,
    env: {},
    auth: null,
    toolPolicy: null,
    errorMessage: null,
    metadata: {},
  };
}

/** The environment to store: a value sent back masked is the stored one. */
export function keptEnv(sent: Record<string, string>, stored: Env) {
  return Object.fromEntries(
    Object.entries(sent).flatMap(([k, v]) =>
      v !== MASKED_ENV_VALUE
        ? [[k, v]]
        : stored && k in stored
          ? [[k, stored[k]!]]
          : []
    )
  );
}
