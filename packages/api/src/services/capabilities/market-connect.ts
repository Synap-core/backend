/**
 * Market connect: how a capability from the catalog connects, read BEFORE it
 * is installed, so the install page can connect first and install last
 * (design b6e873ea S2, founder's answer of 10 Dec 2026: "connect first, the
 * connection stays if the person cancels").
 *
 * What it needs is the ONE derivation (`deriveCapabilityAuth`, its `methods`
 * when the tool declares several ways to connect); this module only adds the
 * person's live state and what only a pod admin can set up (no connection
 * service, or one that does not offer this provider). Pure: the router reads
 * the state (`loadConnState`) and passes it in.
 */

import {
  deriveCapabilityAuth,
  IMPLICIT_AUTH_METHOD_KEY,
  type CapabilityAuthSource,
  type ToolAuthMethodActs,
} from "@synap-core/types/capability-manifest";

/** One way to connect the tool, as the Connect step shows it. */
export interface MarketConnectWay {
  key: string;
  /** The author's name for it ("Synap's GitHub App"); null for a plain tool. */
  label: string | null;
  /** provider: an account signed in through the pod's broker; vault: a key. */
  kind: "provider" | "vault";
  /** kind provider: the broker's provider key (`github`). */
  provider: string | null;
  /** Set when it connects through the person's verified GitHub (`code-host://`), not the broker. */
  codeHost?: true;
  /** Who acts once connected: the service's bot (an App) or the person. */
  acts: ToolAuthMethodActs | null;
  /** What it adds beyond the actions (e.g. `events`). */
  gives: string[];
  /** Only a pod admin connects it (one connection for the whole pod). */
  podWide: boolean;
  /** The actions it unlocks; empty for a plain tool (every action). */
  verbs: string[];
}

export interface MarketConnect {
  /** Most preferred first: `ways[0]` is the recommended way. */
  ways: MarketConnectWay[];
  recommended: string;
  /**
   * true: one of the ways is already connected (`connectedWay`); false: none
   * is; null: the person's connections could not be read ("could not tell"
   * is not "not connected").
   */
  connected: boolean | null;
  connectedWay: string | null;
}

/** Something only a pod admin can set up before the recommended way can connect. */
export interface MarketSetupNeed {
  /** no_broker: the pod has no connection service; not_offered: its service does not offer this provider. */
  need: "no_broker" | "not_offered";
  provider: string;
  who: "admin";
}

/** The live state the router reads (`loadConnState`). */
export interface MarketConnectFacts {
  /** true: a connection service answered; false: none is configured; null: it faulted. */
  broker: boolean | null;
  /** Provider keys the person has connected; null when the list could not be read. */
  connected: ReadonlySet<string> | null;
  /** Provider keys the service offers; null when unknown. */
  available: ReadonlySet<string> | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A capability package nests its definition under `capability`; a cached one is bare. */
function capabilityDef(definition: unknown): CapabilityAuthSource {
  const def = asRecord(definition) ?? {};
  return (asRecord(def.capability) ?? def) as CapabilityAuthSource;
}

/** The ways to connect a capability definition, most preferred first. */
export function marketConnectWays(definition: unknown): MarketConnectWay[] {
  const auth = deriveCapabilityAuth(capabilityDef(definition));
  if (auth.methods) {
    return auth.methods.flatMap((m): MarketConnectWay[] =>
      m.kind === "provider" || m.kind === "vault"
        ? [
            {
              key: m.key,
              label: m.label,
              kind: m.kind,
              provider: m.provider ?? null,
              ...(m.codeHost ? { codeHost: true as const } : {}),
              acts: m.acts,
              gives: m.gives,
              podWide: m.podWide,
              verbs: m.verbs,
            },
          ]
        : []
    );
  }
  if (!auth.required || (auth.kind !== "provider" && auth.kind !== "vault")) {
    return [];
  }
  return [
    {
      key: IMPLICIT_AUTH_METHOD_KEY,
      label: null,
      kind: auth.kind,
      provider: auth.provider ?? null,
      ...(auth.codeHost ? { codeHost: true as const } : {}),
      acts: null,
      gives: [],
      podWide: false,
      verbs: [],
    },
  ];
}

/**
 * How the capability connects and what must be set up first, against the
 * person's live state. `connect` is null for a tool that needs no account.
 * `setup` names what only a pod admin can do for the RECOMMENDED way, and is
 * empty once a way is connected or when the state could not be read (an
 * unknown is never a setup need).
 */
export function marketConnectOf(
  definition: unknown,
  facts: MarketConnectFacts
): { connect: MarketConnect | null; setup: MarketSetupNeed[] } {
  const ways = marketConnectWays(definition);
  if (ways.length === 0) return { connect: null, setup: [] };

  const providerWays = ways.filter((w) => w.kind === "provider" && w.provider);
  let connected: boolean | null = false;
  let connectedWay: string | null = null;
  if (providerWays.length > 0) {
    if (facts.connected === null) {
      connected = null;
    } else {
      const hit = providerWays.find((w) => facts.connected!.has(w.provider!));
      connected = hit !== undefined;
      connectedWay = hit?.key ?? null;
    }
  }

  const setup: MarketSetupNeed[] = [];
  const first = ways[0]!;
  // GitHub (`code-host://`) connects through the Control Plane's verified
  // code-host connection, not the broker: the broker not offering it, or
  // being absent, is no setup need (finding 63c42dc7).
  if (
    connected === false &&
    first.kind === "provider" &&
    first.provider &&
    !first.codeHost
  ) {
    if (facts.broker === false) {
      setup.push({ need: "no_broker", provider: first.provider, who: "admin" });
    } else if (
      facts.broker === true &&
      facts.available !== null &&
      !facts.available.has(first.provider.toLowerCase())
    ) {
      setup.push({
        need: "not_offered",
        provider: first.provider,
        who: "admin",
      });
    }
  }

  return {
    connect: { ways, recommended: first.key, connected, connectedWay },
    setup,
  };
}
