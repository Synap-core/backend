/**
 * The success step after a source is connected — the pure half. Pod
 * document 3cf15254 (design); every decision here, `connect-success.tsx` only
 * draws.
 *
 *   - what the CP's return carries (`codeHost`, `codeHostError`, forwarded by
 *     the pod's `/admin/code-host` bounce) and the one rule that moves the
 *     connect step on (`connectAdvance`);
 *   - which state the step is in, from what the pod PROVED (`successViewOf`:
 *     a success mark is drawn only for a connected account, never for a read
 *     still in flight and never for a failed one);
 *   - what the connection switched on (`verbsOf`, from
 *     `capabilities.registry.sections`) and GitHub's facts (`githubFacts`,
 *     from `preferences.codeHostConnections`).
 *
 * An EMPTY answer and a FAILED read are different facts all the way down.
 */

import {
  resolveActionLabel,
  sentenceCaseLabel,
} from "@synap-core/types/vocabulary";
export {
  clearCodeHostPressed,
  codeHostPressed,
  markCodeHostPressed,
} from "../../../../_lib/connect/code-host-return";
import {
  sameService,
  type ProviderConnectView,
} from "../../../../_lib/connect/provider-connect-model";
import type { FirstSyncView } from "./add-source-model";

// ─── What the CP's return carries ───────────────────────────────────

export type CodeHostResult =
  { kind: "connected" } | { kind: "error"; code: string | null };

const ERROR_CODE = /^[A-Z0-9_]{1,64}$/;

/** `?codeHost=connected|error&codeHostError=CODE`, as the bounce forwards it. */
export function readCodeHostResult(params: {
  get(key: string): string | null;
}): CodeHostResult | null {
  const result = params.get("codeHost");
  if (result === "connected") return { kind: "connected" };
  if (result !== "error") return null;
  const code = params.get("codeHostError");
  return { kind: "error", code: code && ERROR_CODE.test(code) ? code : null };
}

/** The catalog key of a refusal, by the Control Plane's code (never its English). */
export type CodeHostRefusalKey =
  | "connect.codeHost.refused.notYours"
  | "connect.codeHost.refused.noInstall"
  | "connect.codeHost.refused.expired"
  | "connect.codeHost.refused.unreachable"
  | "connect.codeHost.refused.notConfigured"
  | "connect.codeHost.refused.declined"
  | "connect.codeHost.refused.other";

export function codeHostRefusalKey(code: string | null): CodeHostRefusalKey {
  switch (code) {
    case "CODE_HOST_INSTALLATION_NOT_YOURS":
      return "connect.codeHost.refused.notYours";
    case "CODE_HOST_NO_INSTALLATION":
      return "connect.codeHost.refused.noInstall";
    case "CODE_HOST_STATE_INVALID":
      return "connect.codeHost.refused.expired";
    case "CODE_HOST_UNREACHABLE":
    case "CODE_HOST_ERROR":
    case "CODE_HOST_MALFORMED":
      return "connect.codeHost.refused.unreachable";
    case "CODE_HOST_NOT_CONFIGURED":
      return "connect.codeHost.refused.notConfigured";
    case "CODE_HOST_AUTHORIZATION_REFUSED":
      return "connect.codeHost.refused.declined";
    default:
      return "connect.codeHost.refused.other";
  }
}

// ─── The connect step moves on by itself ────────────────────────────

/**
 * Whether the connect step goes on to the success step now.
 *   - the CP said `error`: never (the refusal is shown, the widget stays);
 *   - the CP said `connected`: at once, before the read answers (the next
 *     step proves it);
 *   - an account that reads connected, when this was a plain connect, or,
 *     for a person who came from an app, one connected at the broker whose
 *     install waits on an admin (`pendingInstall`);
 *   - an ADD or a RECONNECT starts connected, so mount proves nothing: it
 *     moves on only for a NEW connection the wait saw (the hook's own
 *     `onChange`), or, for GitHub whose sign-in leaves the page, when the
 *     person pressed Connect here and came back to a connected read
 *     (`pressed`).
 */
export function connectAdvance(input: {
  connected: boolean;
  fresh: boolean;
  result: CodeHostResult | null;
  pressed: boolean;
  /** The account is connected at the broker, its install waits on an admin. */
  pendingInstall?: boolean;
  /** An app asked to be sent back once the person is connected. */
  appReturn?: boolean;
  /** This is the code-host (GitHub) flow: the only one a press mark proves. */
  codeHost?: boolean;
}): boolean {
  if (input.result?.kind === "error") return false;
  if (input.result?.kind === "connected") return true;
  // An app is waiting for the person: the sign-in is done, and what still
  // waits (an admin's yes) is no reason to keep them here. The same proof as
  // a connected read: not by mount alone for an add or a reconnect.
  if (input.appReturn && input.pendingInstall) {
    // A press mark is GitHub's own (its sign-in leaves the page); a broker
    // account never reads it, so a stale mark advances nothing there.
    return !input.fresh || (input.pressed && input.codeHost === true);
  }
  if (!input.connected) return false;
  return !input.fresh || input.pressed;
}

// ─── The state of the step ──────────────────────────────────────────

/** How long "Checking…" stays plain before it says it is slow. */
export const ARRIVING_SLOW_MS = 2500;

export type SuccessView =
  | { state: "arriving"; slow: boolean }
  | { state: "success" }
  /** Connected at the broker, its install waits on a yes. */
  | { state: "needsYes"; proposalId: string }
  | { state: "failed"; why: "readFailed" | "notConnected" };

/**
 * A success mark needs proof: the provider row reads connected. A read still
 * in flight is "arriving"; a failed read is a failure to say so, never a
 * success and never "nothing".
 */
export function successViewOf(
  view: ProviderConnectView | null,
  slow: boolean
): SuccessView {
  if (!view || view.kind === "loading" || view.kind === "waiting") {
    return { state: "arriving", slow };
  }
  if (view.kind === "connected") return { state: "success" };
  if (view.kind === "pending_install" && view.proposalIds[0]) {
    return { state: "needsYes", proposalId: view.proposalIds[0] };
  }
  if (view.kind === "failed") return { state: "failed", why: "readFailed" };
  return { state: "failed", why: "notConnected" };
}

// ─── What it switched on ────────────────────────────────────────────

/** `capabilities.registry.sections` → `integrations[]`, only what this reads. */
export interface IntegrationLike {
  name: string;
  /** The package (capability) this integration belongs to; null when un-packaged. */
  containerId?: string | null;
  connection?: { provider: string } | null;
  verbs: ReadonlyArray<{
    id: string;
    label?: string | null;
    kind?: string;
    governance?: string;
    effectiveExecMode?: string;
  }>;
}

export interface SwitchedOnVerb {
  id: string;
  /** In the product's words (the vocabulary door). */
  label: string;
  /** The verb files a review first; drawn with a readable mark. */
  asksFirst: boolean;
}

/**
 * The verbs the service's tool brings, once each, the ones that run now
 * before the ones that ask first. A key package is matched by its capability
 * id (`containerId`), never by a display name; an account by the integration
 * whose connection is this provider (else whose name is this service).
 */
export function verbsOf(
  integrations: readonly IntegrationLike[],
  service: string,
  containerId?: string
): SwitchedOnVerb[] {
  const seen = new Set<string>();
  const out: SwitchedOnVerb[] = [];
  for (const i of integrations) {
    const matches = containerId
      ? i.containerId === containerId
      : (i.connection?.provider &&
          sameService(i.connection.provider, service)) ||
        sameService(i.name, service);
    if (!matches) continue;
    for (const v of i.verbs) {
      if (seen.has(v.id)) continue;
      seen.add(v.id);
      out.push({
        id: v.id,
        label: v.label ? sentenceCaseLabel(v.label) : resolveActionLabel(v.id),
        asksFirst: v.governance
          ? v.governance !== "auto"
          : v.effectiveExecMode !== "auto",
      });
    }
  }
  return out.sort((a, b) => Number(a.asksFirst) - Number(b.asksFirst));
}

// ─── GitHub's facts ─────────────────────────────────────────────────

/** `preferences.codeHostConnections` → `connections[]`, only what this reads. */
export interface CodeHostConnectionLike {
  installationId: string;
  account: { login: string };
  repositories?:
    | {
        selection: "all" | "selected";
        names: readonly string[];
        truncated: boolean;
      }
    | { error: string };
}

export interface GithubFacts {
  logins: string[];
  installations: number;
  /**
   * `counted`: the repositories the installations cover (`plus`: more than
   * listed); `unreadable`: a list the Control Plane could not read (never
   * drawn as zero); `unknown`: the read did not ask for them.
   */
  repositories:
    | { kind: "counted"; count: number; plus: boolean }
    | { kind: "unreadable" }
    | { kind: "unknown" };
}

export function githubFacts(
  connections: readonly CodeHostConnectionLike[]
): GithubFacts {
  const logins = [...new Set(connections.map((c) => c.account.login))];
  let count = 0;
  let plus = false;
  let unreadable = false;
  let any = false;
  for (const c of connections) {
    const r = c.repositories;
    if (!r) continue;
    any = true;
    if ("error" in r) unreadable = true;
    else {
      count += r.names.length;
      plus = plus || r.truncated;
    }
  }
  return {
    logins,
    installations: connections.length,
    repositories: unreadable
      ? { kind: "unreadable" }
      : any
        ? { kind: "counted", count, plus }
        : { kind: "unknown" },
  };
}

// ─── The account line ───────────────────────────────────────────────

/**
 * The account's own name (an e-mail, a login) from the Sources list, for this
 * service. The account a sign-in just added or reconnected (the row the pod
 * marks `landed`): its name, even among several. Else one account: its name;
 * several: how many. None named: nothing, never invented.
 */
export function accountLineOf(
  services: ReadonlyArray<{
    provider: string;
    connections: ReadonlyArray<{
      provider: string;
      kind: string;
      account: string | null;
      landed?: boolean;
    }>;
  }>,
  service: string
): { kind: "one"; label: string } | { kind: "many"; n: number } | null {
  const accounts = services
    .flatMap((s) => s.connections)
    .filter((c) => c.kind === "account" && sameService(c.provider, service));
  const added = accounts.find((c) => c.landed)?.account?.trim();
  if (added) return { kind: "one", label: added };
  if (accounts.length > 1) return { kind: "many", n: accounts.length };
  const label = accounts[0]?.account?.trim();
  return label ? { kind: "one", label } : null;
}

// ─── What the source skips ──────────────────────────────────────────

/**
 * The registry id and page of the connection this sign-in added: the row the
 * pod marks `landed`, else the service's only account. Several accounts and
 * none marked: no connection is singled out, so nothing is guessed.
 */
export function landedConnectionOf(
  services: ReadonlyArray<{
    connections: ReadonlyArray<{
      provider: string;
      kind: string;
      landed?: boolean;
      href: string | null;
    }>;
  }>,
  service: string
): { id: string; href: string } | null {
  const accounts = services
    .flatMap((s) => s.connections)
    .filter((c) => c.kind === "account" && sameService(c.provider, service));
  const one =
    accounts.find((c) => c.landed) ??
    (accounts.length === 1 ? accounts[0] : undefined);
  const match = one?.href ? /^\/sources\/([^/?#]+)$/.exec(one.href) : null;
  if (!one?.href || !match) return null;
  return { id: decodeURIComponent(match[1]!), href: one.href };
}

/**
 * The labels of the skip rules in force on a connection, as its source page
 * shows them (the person's `exclude` rules, each once, in the pod's order).
 * Suggested rules are not in force; a kind whose read failed adds none.
 */
export function skipRuleLabelsOf(
  kinds: ReadonlyArray<{
    exclude: ReadonlyArray<{ key: string; label: string }>;
    error?: string;
  }>
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const k of kinds) {
    if (k.error) continue;
    for (const r of k.exclude) {
      if (seen.has(r.key)) continue;
      seen.add(r.key);
      out.push(r.label);
    }
  }
  return out;
}

// ─── A feed's address, and a webhook's first delivery ───────────────

/** A query parameter whose name says it carries a credential. */
const SECRET_PARAM = /key|token|secret|auth|sig|pass|pwd|credential|bearer/i;

/**
 * The address of a feed as the success step may show it: no userinfo
 * (`user:pass@`), no query parameter that looks like a key or a token, no
 * fragment. An address that cannot be read as a URL shows nothing (it could
 * carry a key we cannot find), never the raw text.
 */
export function addressWithoutKeyOf(
  raw: string | null | undefined
): string | null {
  const text = raw?.trim();
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  url.username = "";
  url.password = "";
  url.hash = "";
  for (const name of [...url.searchParams.keys()]) {
    if (SECRET_PARAM.test(name)) url.searchParams.delete(name);
  }
  return url.toString();
}

/**
 * Has an incoming webhook received its first delivery? From
 * `connectors.sources` (`services[].connections[].intakes[].lastArrivalAt`).
 * Only an arrival the pod recorded is "arrived"; a source the list does not
 * show yet is still "waiting" (nothing proven); a failed read is its own
 * state, never "waiting".
 */
export type FirstDeliveryView =
  | { state: "waiting" }
  | { state: "arrived"; at: Date }
  | { state: "readFailed" };

export function firstDeliveryOf(
  read: {
    isError: boolean;
    data?: {
      services: ReadonlyArray<{
        connections: ReadonlyArray<{
          id: string;
          intakes: ReadonlyArray<{ lastArrivalAt: string | null }>;
        }>;
      }>;
    };
  },
  sourceId: string
): FirstDeliveryView {
  if (read.isError) return { state: "readFailed" };
  const latest = (read.data?.services ?? [])
    .flatMap((s) => s.connections)
    .filter((c) => c.id === sourceId)
    .flatMap((c) => c.intakes)
    .map((i) => i.lastArrivalAt)
    .filter((a): a is string => !!a)
    .sort()
    .at(-1);
  return latest
    ? { state: "arrived", at: new Date(latest) }
    : { state: "waiting" };
}

/** How long a webhook may wait before the step says it is worth checking the service. */
export const FIRST_DELIVERY_STUCK_MS = 60_000;

/** How often the waiting webhook step asks again (gentle: it can wait for minutes). */
export const FIRST_DELIVERY_POLL_MS = 5000;

// ─── A feed's mark ──────────────────────────────────────────────────

/**
 * The mark a followed feed earns from its first read: only a read that ran is
 * a success; one still going is waiting; one that failed, is paused, is not
 * followed, or could not be checked asks for a look (`attention`).
 */
export function feedMarkOf(
  sync: FirstSyncView
): "success" | "waiting" | "attention" {
  switch (sync.state) {
    case "synced":
      return "success";
    case "loading":
    case "running":
    case "late":
      return "waiting";
    default:
      return "attention";
  }
}

// ─── A saved key's check ────────────────────────────────────────────

/** What `capabilities.credentials.check` answers (decision 746c54ba). */
export type KeyCheckAnswer =
  | { status: "none" }
  | { status: "ok" }
  | {
      status: "failed";
      code:
        | "refused"
        | "rejected"
        | "service_error"
        | "unreachable"
        | "timeout"
        | "not_runnable";
      httpStatus: number | null;
      reason: string;
    };

/** Why a key failed its check, as the step says it. */
export type KeyFailedCode = Exclude<
  Extract<KeyCheckAnswer, { status: "failed" }>["code"],
  "not_runnable"
>;

/**
 * The state a saved key's success step is in, one at a time:
 *   checking   the check is running (or running again): no mark yet;
 *   connected  the service answered with this key;
 *   saved      the package declares no check: saved, nothing more claimed;
 *   failed     the service did not take the key, or could not be reached;
 *   unchecked  the check itself could not run (the request failed, or the
 *              pod could not make the call): the key is saved, not judged.
 * A failed request is never folded into `saved` or `connected`.
 */
export type KeyCheckView =
  | { state: "checking" }
  | { state: "connected" }
  | { state: "saved" }
  | { state: "failed"; code: KeyFailedCode; httpStatus: number | null }
  | { state: "unchecked" };

export function keyCheckViewOf(read: {
  isError: boolean;
  isFetching: boolean;
  data?: KeyCheckAnswer;
}): KeyCheckView {
  if (read.isFetching) return { state: "checking" };
  if (read.isError) return { state: "unchecked" };
  const answer = read.data;
  if (!answer) return { state: "checking" };
  if (answer.status === "ok") return { state: "connected" };
  if (answer.status === "none") return { state: "saved" };
  if (answer.code === "not_runnable") return { state: "unchecked" };
  return { state: "failed", code: answer.code, httpStatus: answer.httpStatus };
}
