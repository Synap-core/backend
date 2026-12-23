/**
 * "Connect your AI": the pure decisions behind the tile grid
 * (`ConnectAgentGrid`). What the catalog says (`machines.agentTemplates`),
 * what this person has (`presence.factors` for the Synap Cloud link,
 * `apiKeys.list` for the AIs already connected) and where the person is in
 * the flow become ONE screen. The way to connect is the contract's
 * (`resolveConnect`, `@synap-core/types/agent-template`), never re-derived.
 *
 * Three facts are never folded into each other:
 *   - a FAILED read is its own screen (never "connected", never "empty");
 *   - an EMPTY catalog (not synced yet) is not a failed read;
 *   - "waiting for approval" is not "connected".
 */
import {
  BLOCKED_DEEPLINK_SCHEMES,
  resolveConnect,
  type AgentTemplateConnect,
  type ResolvedConnect,
} from "@synap-core/types/agent-template";

/** How many tiles the first screen shows: the lowest ranks. */
export const FIRST_TILES = 6;
/** How long "connecting" runs before a help door is offered (ms). */
export const HELP_DELAY_MS = 45_000;
/** How often the pod is asked whether the AI arrived while a way is open (ms). */
export const CONNECTION_POLL_MS = 4_000;

/** One installed template as the picker draws it (`machines.agentTemplates`). */
export interface PickerTemplate {
  slug: string;
  name: string;
  harness: string;
  description: string | null;
  tags: string[];
  worker: boolean;
  mark: string | null;
  connect: AgentTemplateConnect | null;
}

/** A query as the model reads it: three facts, never one folded. */
export interface QueryRead<T> {
  isError: boolean;
  data: T | undefined;
}

export type CatalogRead =
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "empty" }
  | { kind: "ready"; templates: PickerTemplate[] };

/**
 * Lower `rank` first; a template with none after every ranked one; name then
 * slug break ties so the order is stable. Never mutates its input.
 */
export function sortByRank(
  templates: readonly PickerTemplate[]
): PickerTemplate[] {
  const rankOf = (t: PickerTemplate) =>
    t.connect?.rank ?? Number.POSITIVE_INFINITY;
  return [...templates].sort((a, b) => {
    const byRank = rankOf(a) - rankOf(b);
    if (byRank !== 0 && !Number.isNaN(byRank)) return byRank;
    return a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug);
  });
}

/**
 * The catalog read. Only a template that says how a person connects it is a
 * tile (`connect` null = not declared: nothing to show). A failed read is
 * `failed` whatever data an earlier read left; a read with no connectable
 * template is `empty`.
 */
export function catalogOf(
  q: QueryRead<readonly PickerTemplate[]>
): CatalogRead {
  if (q.isError) return { kind: "failed" };
  if (q.data === undefined) return { kind: "loading" };
  const connectable = q.data.filter((t) => t.connect !== null);
  return connectable.length === 0
    ? { kind: "empty" }
    : { kind: "ready", templates: sortByRank(connectable) };
}

export type CloudRead =
  { kind: "loading" } | { kind: "failed" } | { kind: "read"; linked: boolean };

/**
 * `presence.factors`'s `cloudLinked`. `null` is the pod saying it could not
 * tell: a failed read, never "not linked" (that would offer "Link Synap
 * Cloud" to someone who may already have it).
 */
export function cloudOf(
  q: QueryRead<{ cloudLinked: boolean | null }>
): CloudRead {
  if (q.isError) return { kind: "failed" };
  if (q.data === undefined) return { kind: "loading" };
  if (q.data.cloudLinked === null) return { kind: "failed" };
  return { kind: "read", linked: q.data.cloudLinked };
}

/** The keys `apiKeys.list` returns, as far as this grid reads them. */
export interface KeyLike {
  connectedAgent: boolean;
  heldByAgent: boolean;
  awaitingApproval: boolean;
}

export interface Counts {
  /** AIs connected (`connectedAgent`: the pod's own predicate). */
  connected: number;
  /** AIs linked whose key waits for the person's OK. */
  awaiting: number;
}

export type ConnectionRead =
  { kind: "loading" } | { kind: "failed" } | ({ kind: "read" } & Counts);

export function connectionOf(q: QueryRead<readonly KeyLike[]>): ConnectionRead {
  if (q.isError) return { kind: "failed" };
  if (q.data === undefined) return { kind: "loading" };
  return {
    kind: "read",
    connected: q.data.filter((k) => k.connectedAgent).length,
    awaiting: q.data.filter((k) => k.heldByAgent && k.awaitingApproval).length,
  };
}

/**
 * A deeplink is catalog text from outside this pod: only a link that cannot
 * run script is ever opened. An app's own scheme (`cursor:`, `vscode:`) is
 * fine; `javascript:`, `data:`, `vbscript:`, `file:` and anything that does
 * not parse are not.
 */
export function safeDeeplink(href: string | undefined): string | null {
  if (!href) return null;
  try {
    return (BLOCKED_DEEPLINK_SCHEMES as readonly string[]).includes(
      new URL(href).protocol
    )
      ? null
      : href;
  } catch {
    return null;
  }
}

/** The web door of a person's own AI app (`/connect`), for a named client. */
export function webConnectHref(clientName: string): string {
  const params = new URLSearchParams({
    integration: "custom",
    agent_type: "claude-web",
    client_name: clientName,
  });
  return `/connect?${params.toString()}`;
}

/** Where the flow stands: what the person has done, not what the pod says. */
export interface FlowState {
  /** The tile picked (slug); null = the grid. */
  picked: string | null;
  /** The person acted (opened the link, copied the text): the wait began. */
  acted: boolean;
  /** The counts when the tile was picked; null until a read answers. */
  baseline: Counts | null;
  showAll: boolean;
}

export const FLOW_START: FlowState = {
  picked: null,
  acted: false,
  baseline: null,
  showAll: false,
};

export type GridScreen =
  | { screen: "loading" }
  | { screen: "failed"; of: "catalog" | "cloud" | "connection" }
  | { screen: "empty" }
  | {
      screen: "grid";
      shown: PickerTemplate[];
      total: number;
      showAll: boolean;
    }
  | {
      screen: "method";
      template: PickerTemplate;
      resolved: Extract<ResolvedConnect, { state: "method" }>;
      /** The deeplink, once checked (`safeDeeplink`); absent = none to open. */
      deeplink: string | null;
      connecting: boolean;
    }
  | {
      screen: "pod-door";
      template: PickerTemplate;
      door: "cli" | "connect";
      connecting: boolean;
    }
  | { screen: "computer"; template: PickerTemplate }
  | { screen: "needs-cloud"; template: PickerTemplate }
  | { screen: "approval"; template: PickerTemplate }
  | { screen: "connected"; template: PickerTemplate };

export interface GridInput {
  catalog: CatalogRead;
  cloud: CloudRead;
  connection: ConnectionRead;
  flow: FlowState;
  podUrl: string;
  /** The caller draws its own page for a template that runs on a computer. */
  hasComputerSlot: boolean;
}

/**
 * The ONE screen. A way that is open watches the connection: connected only
 * when the pod counts MORE connected AIs than when the tile was picked
 * (an AI that was already there is not this one), waiting only when it
 * counts more keys waiting for the OK.
 */
export function deriveScreen(input: GridInput): GridScreen {
  const { catalog, cloud, connection, flow } = input;
  if (catalog.kind === "failed") return { screen: "failed", of: "catalog" };
  if (catalog.kind === "loading") return { screen: "loading" };
  if (catalog.kind === "empty") return { screen: "empty" };
  if (cloud.kind === "failed") return { screen: "failed", of: "cloud" };
  if (cloud.kind === "loading") return { screen: "loading" };

  const template = flow.picked
    ? catalog.templates.find((t) => t.slug === flow.picked)
    : undefined;
  if (!template) {
    const shown = flow.showAll
      ? catalog.templates
      : catalog.templates.slice(0, FIRST_TILES);
    return {
      screen: "grid",
      shown,
      total: catalog.templates.length,
      showAll: flow.showAll,
    };
  }

  if (input.hasComputerSlot && template.connect?.needsComputer)
    return { screen: "computer", template };

  // A way is open: say what the pod now counts.
  if (connection.kind === "failed")
    return { screen: "failed", of: "connection" };
  if (connection.kind === "read" && flow.baseline) {
    if (connection.connected > flow.baseline.connected)
      return { screen: "connected", template };
    if (connection.awaiting > flow.baseline.awaiting)
      return { screen: "approval", template };
  }

  const resolved = resolveConnect(template.connect, {
    cloudLinked: cloud.linked,
    podUrl: input.podUrl,
  });
  switch (resolved.state) {
    case "method": {
      const deeplink = safeDeeplink(resolved.deeplink);
      const usable =
        resolved.method === "deeplink"
          ? deeplink !== null
          : resolved.method === "command"
            ? !!resolved.command
            : !!resolved.steps?.length;
      // A way with nothing safe to show falls to the door that needs none.
      if (!usable)
        return {
          screen: "pod-door",
          template,
          door: template.connect?.needsComputer ? "cli" : "connect",
          connecting: flow.acted,
        };
      return {
        screen: "method",
        template,
        resolved,
        deeplink,
        connecting: flow.acted,
      };
    }
    case "pod-door":
      return {
        screen: "pod-door",
        template,
        door: resolved.door,
        connecting: flow.acted,
      };
    default:
      // `none` cannot reach here (a tile always has `connect`); the way to
      // Synap Cloud is the same offer.
      return { screen: "needs-cloud", template };
  }
}

/** The help door of a wait that has gone on: none before the delay. */
export function helpDoorOf(
  template: Pick<PickerTemplate, "connect" | "name">,
  elapsedMs: number
): { kind: "docs"; href: string } | { kind: "connect"; href: string } | null {
  if (elapsedMs < HELP_DELAY_MS) return null;
  const docs = template.connect?.docs;
  return docs
    ? { kind: "docs", href: docs }
    : { kind: "connect", href: webConnectHref(template.name) };
}

/** The tile's second line: where the AI runs. */
export function runsOf(t: Pick<PickerTemplate, "connect">): "computer" | "web" {
  return t.connect?.needsComputer ? "computer" : "web";
}

/**
 * The logo key of a template: its `mark`, else its bare slug. An added
 * source's slug is qualified (`acme/foo`); the logo is the part after the
 * last "/".
 */
export function markOf(t: Pick<PickerTemplate, "mark" | "slug">): string {
  return t.mark ?? t.slug.slice(t.slug.lastIndexOf("/") + 1);
}
