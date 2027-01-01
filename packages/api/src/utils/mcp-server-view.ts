/**
 * What of a connected tool server's settings leaves the pod: every door that
 * answers with one (`mcpServers.*`, `workspaces.getMcpServers`) goes through
 * here. Its address, its command and its environment may all hold a key.
 *
 *   may not manage it   its name and state, nothing it is started with;
 *   may manage it       its settings, but the environment's values: no page
 *                       needs them back (`keptEnv` puts them back on a save).
 *   nobody              who set its address (`shared-key-target.ts`).
 */

/** In place of each environment value. */
export const MASKED_ENV_VALUE = "••••";

type Env = Record<string, string> | null | undefined;

export const maskedEnv = (env: Env): Record<string, string> =>
  Object.fromEntries(Object.keys(env ?? {}).map((k) => [k, MASKED_ENV_VALUE]));

interface Settings {
  command: string | null;
  args: string[];
  url: string | null;
  env: Record<string, string>;
  auth: unknown;
  toolPolicy: unknown;
  errorMessage: string | null;
  metadata: Record<string, unknown>;
}

/** One `mcp_servers` row as this caller reads it. */
export function mcpServerFor<T extends Settings>(row: T, manages: boolean): T {
  return manages
    ? { ...row, env: maskedEnv(row.env), targetVouchedBy: null }
    : {
        ...row,
        command: null,
        args: [],
        url: null,
        env: {},
        auth: null,
        toolPolicy: null,
        errorMessage: null,
        metadata: {},
        targetVouchedBy: null,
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
