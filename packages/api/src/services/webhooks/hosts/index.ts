/**
 * The hosts `inbound_source.connect` can hand a source to: ONE registry, so
 * the verb's `host` values, the stored card's re-read and the core's dispatch
 * all derive from the same list. A new host is a new adapter file here
 * (`./types.ts` is the contract), never a branch in the core.
 *
 * Imports types, zod and the redaction helpers only: the verb's handler and
 * the approval executor read it without loading the connect door.
 */
import { githubHost, type GithubConnectRequest } from "./github.js";
import type { HostRequestBase, InboundSourceHostAdapter } from "./types.js";
import { vercelHost, type VercelConnectRequest } from "./vercel.js";

export const INBOUND_SOURCE_HOST_ADAPTERS = {
  vercel: vercelHost,
  github: githubHost,
} as const;

export type InboundSourceHost = keyof typeof INBOUND_SOURCE_HOST_ADAPTERS;

/** The host values, in registry order (the first is the verb's default). */
export const INBOUND_SOURCE_HOSTS = Object.keys(
  INBOUND_SOURCE_HOST_ADAPTERS
) as [InboundSourceHost, ...InboundSourceHost[]];

/** A request for any registered host. */
export type HostConnectRequest = VercelConnectRequest | GithubConnectRequest;

/**
 * Compile-time floor: every registered host has its request in the union,
 * and the union names no host the registry lacks.
 */
type _HostsClassified = [HostConnectRequest["host"]] extends [InboundSourceHost]
  ? [InboundSourceHost] extends [HostConnectRequest["host"]]
    ? true
    : never
  : never;
const _hostsClassified: _HostsClassified = true;
void _hostsClassified;

/**
 * The adapter a request names, seen through the contract the core uses (the
 * core never reads a host's own fields: it hands them back to that adapter).
 */
export type AnyHostAdapter = InboundSourceHostAdapter<
  HostRequestBase,
  { kind: string },
  object,
  object
>;

export function isInboundSourceHost(host: unknown): host is InboundSourceHost {
  return (
    typeof host === "string" &&
    Object.prototype.hasOwnProperty.call(INBOUND_SOURCE_HOST_ADAPTERS, host)
  );
}

export function hostAdapter(host: InboundSourceHost): AnyHostAdapter {
  return INBOUND_SOURCE_HOST_ADAPTERS[host] as unknown as AnyHostAdapter;
}

export type { GithubConnectRequest } from "./github.js";
export type { VercelConnectRequest } from "./vercel.js";
export { VERCEL_TARGETS } from "./vercel.js";
