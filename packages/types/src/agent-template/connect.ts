/**
 * What a person sees of an agent template's `connect`: ONE pure function from
 * the template's declared way to connect and what this pod knows (is the
 * control plane linked) to one of four states. Every text it returns is COPY
 * for a person to open, paste or read: nothing here, and nothing on the pod,
 * ever executes it.
 *
 * Pure: no database, no Node API.
 */

import type { AgentTemplateConnect, ConnectMethod } from "./index.js";

/**
 * The control plane's MCP connector: OAuth, nothing secret in the link. The
 * same address as `MANAGED_MCP_URL` in synap-cli (`src/lib/auth.ts`): change
 * one, change the other.
 */
export const MANAGED_MCP_URL = "https://mcp.synap.live";

export type ResolvedConnect =
  | ({
      state: "method";
      address: "managed";
      mcpUrl: typeof MANAGED_MCP_URL;
      method: Exclude<ConnectMethod, "cli">;
    } & { deeplink?: string; command?: string; steps?: string[] })
  | { state: "pod-door"; door: "cli" | "connect" }
  | { state: "needs-cloud" }
  | { state: "none" };

export interface ResolveConnectContext {
  /**
   * Is this pod linked to the control plane. `null` = not measured (never
   * folded into `true`): a method that needs the link is not offered.
   */
  cloudLinked: boolean | null;
  /** The pod's own address (a pod door is reached from it, not from here). */
  podUrl: string;
  /** What the connector is called in the agent; default `synap`. */
  name?: string;
}

const PLACEHOLDER = /\{(mcpUrl|name|configBase64)\}/g;

function fill(
  text: string,
  values: Record<string, string>,
  encode: (value: string) => string = (v) => v
): string {
  return text.replace(PLACEHOLDER, (whole, key: string) =>
    values[key] === undefined ? whole : encode(values[key])
  );
}

export function resolveConnect(
  connect: AgentTemplateConnect | null | undefined,
  context: ResolveConnectContext
): ResolvedConnect {
  if (!connect) return { state: "none" };
  const podDoor: ResolvedConnect = {
    state: "pod-door",
    door: connect.needsComputer ? "cli" : "connect",
  };
  // The CLI method runs against the pod itself, whatever the address says.
  if (connect.method === "cli" || connect.address === "pod") return podDoor;
  if (context.cloudLinked !== true)
    return connect.address === "both" ? podDoor : { state: "needs-cloud" };

  const values = { mcpUrl: MANAGED_MCP_URL, name: context.name ?? "synap" };
  return {
    state: "method",
    address: "managed",
    mcpUrl: MANAGED_MCP_URL,
    method: connect.method,
    ...(connect.deeplink !== undefined && {
      // A deeplink carries every value as a URL parameter: encoded. A
      // command or a step is read or pasted as text: raw.
      deeplink: fill(
        connect.deeplink,
        {
          ...values,
          configBase64: btoa(JSON.stringify({ url: MANAGED_MCP_URL })),
        },
        encodeURIComponent
      ),
    }),
    ...(connect.command !== undefined && {
      command: fill(connect.command, values),
    }),
    ...(connect.steps !== undefined && {
      steps: connect.steps.map((s) => fill(s, values)),
    }),
  };
}
