/**
 * Connecting ONE provider account on the web — the pure half (lane A3,
 * founder 30 Nov 2026: "pod admin too, now").
 *
 * Every client connects through the same pod door: `connectors.session`
 * starts a session with whichever broker the pod has (the control plane, or
 * the pod's own broker key — decision 31365424, customers bring their own),
 * and BOTH brokers hand back a hosted sign-in page (`connectLink`). The web
 * opens that page in a new tab, then asks the pod again: `connectors.connections`
 * (the post-sign-in refetch that mirrors a new connection into the pod) and
 * `connectors.providers` (whether this provider now reads connected). The
 * Review page's provide-a-connection ask does the same (`provide-connect.ts`,
 * whose link check, poll pace and wait life this reuses).
 *
 * What is decided here, from the pod's reads only:
 *   - the ONE view of this provider's account (`providerConnectView`): a read
 *     in flight, a failed read (never "no broker"), no broker configured, a
 *     broker that does not offer this provider, not connected, needs
 *     reconnecting, connected but its install waits on an approval,
 *     connected, or waiting for the sign-in to finish;
 *   - the wait (`connectWaitReducer`): it ends when the provider reads
 *     connected, or connected with its install waiting on an approval (the
 *     pod reads that row `connected: false` + `pendingInstall`, so a wait on
 *     `connected` alone never ended); for a reconnect, only through a
 *     connection other than the one already listed. It also ends when the
 *     person stops it, when the sign-in tab was closed and stayed closed for
 *     a grace (the broker's page may close itself on success, so the pod is
 *     asked again first), or after the pod's own life for a pending connect;
 *   - which provider row a link's service names (`findProviderRow`): Synap AI
 *     says `gmail`, the pod's row is the broker's key `google-mail`.
 */

import {
  isCodeHostProvider,
  normalizeServiceId,
} from "@synap-core/types/service-marks";
import { CONNECT_WAIT_MINUTES } from "../../(admin)/review/_lib/provide-connect";

/** One provider row of `connectors.providers` — only what this reads. */
export interface ProviderRowLike {
  id: string;
  connected: boolean;
  connectionId?: string;
  pendingInstall?: { proposalIds: string[] } | null;
}

/** `connectors.providers`' answer — only what this reads. */
export interface ProvidersAnswerLike {
  /** Absent on a pod older than this field: then "no broker" is never claimed. */
  configured?: boolean;
  nangoStatus: "ok" | "error";
  providers: readonly ProviderRowLike[];
}

export type ProvidersRead =
  | { state: "loading" }
  | { state: "failed" }
  | { state: "read"; answer: ProvidersAnswerLike };

/**
 * The capability card's own word on the account, when the page has one
 * (`card.connection.state`). Only `expired` changes the answer: the providers
 * door lists a connection whose access died as still listed.
 */
export type CardConnectionState =
  "connected" | "missing" | "expired" | "unavailable" | null;

export type ConnectNote = "connected" | "expired" | "closed" | null;

/**
 * How long a closed sign-in tab is given before the wait says so: the
 * broker's page may close itself once the sign-in is done, before the pod
 * has mirrored the new connection. Three re-reads at the poll pace.
 */
export const SIGN_IN_CLOSED_GRACE_MS = 12_000;

export type ConnectWait =
  | {
      phase: "idle";
      note: ConnectNote;
      /**
       * With `note: "connected"`: the broker connection the wait saw land
       * (the new one, for an added account or a reconnect), when it knew it.
       */
      connectionId?: string | null;
    }
  | { phase: "starting" }
  | {
      phase: "waiting";
      startedAt: number;
      /** The sign-in page, for a browser that blocked the new tab. */
      link: string;
      blocked: boolean;
      /** A reconnect: the account is already listed, so "connected" proves nothing. */
      reconnect: boolean;
      /**
       * The connection listed when a reconnect started; only a DIFFERENT one
       * ends the wait. A broker that re-authorises the same connection keeps
       * its id, and the pod clears "expired" only after a real call succeeds,
       * so such a reconnect cannot be seen: the person ends the wait. Null when
       * the id is unknown (then nothing but the person ends it).
       */
      baseline: string | null;
      /** When the sign-in tab was first seen closed (a connect only). */
      closedSince: number | null;
    };

export type ConnectWaitEvent =
  | { type: "start" }
  | {
      type: "started";
      now: number;
      link: string;
      blocked: boolean;
      reconnect: boolean;
      baseline: string | null;
    }
  | { type: "start_failed" }
  /**
   * A re-read while waiting: the provider's row as it reads now. A FAILED
   * re-read ticks too, as not connected, so the wait still expires.
   */
  | {
      type: "tick";
      now: number;
      connected: boolean;
      connectionId: string | null;
      /**
       * The row reads `pendingInstall`: the account IS connected at the
       * broker, its install waits on an approval. The sign-in is done.
       */
      pendingInstall?: boolean;
      /** The sign-in tab this page opened is closed now. */
      tabClosed?: boolean;
    }
  | { type: "cancel" };

export const CONNECT_WAIT_IDLE: ConnectWait = { phase: "idle", note: null };

export function connectWaitReducer(
  state: ConnectWait,
  event: ConnectWaitEvent
): ConnectWait {
  switch (event.type) {
    case "start":
      return state.phase === "idle" ? { phase: "starting" } : state;
    case "started":
      return state.phase === "starting"
        ? {
            phase: "waiting",
            startedAt: event.now,
            link: event.link,
            blocked: event.blocked,
            reconnect: event.reconnect,
            baseline: event.baseline,
            closedSince: null,
          }
        : state;
    case "start_failed":
      return state.phase === "starting" ? CONNECT_WAIT_IDLE : state;
    case "cancel":
      return CONNECT_WAIT_IDLE;
    case "tick": {
      if (state.phase !== "waiting") return state;
      if (
        (event.connected || event.pendingInstall === true) &&
        (!state.reconnect || isNewConnection(state, event))
      ) {
        return {
          phase: "idle",
          note: "connected",
          connectionId: event.connectionId,
        };
      }
      if (event.now - state.startedAt > CONNECT_WAIT_MINUTES * 60_000) {
        return { phase: "idle", note: "expired" };
      }
      // A reconnect cannot be seen land (the same connection id), so a closed
      // tab says nothing there: the person presses Done.
      if (!event.tabClosed || state.reconnect) {
        return state.closedSince === null
          ? state
          : { ...state, closedSince: null };
      }
      if (state.closedSince === null) {
        return { ...state, closedSince: event.now };
      }
      return event.now - state.closedSince >= SIGN_IN_CLOSED_GRACE_MS
        ? { phase: "idle", note: "closed" }
        : state;
    }
  }
}

/** A reconnect ends only on a connection other than the one it started from. */
function isNewConnection(
  state: { baseline: string | null },
  event: { connectionId: string | null }
): boolean {
  return (
    state.baseline !== null &&
    event.connectionId !== null &&
    event.connectionId !== state.baseline
  );
}

export type ProviderConnectView =
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "no_broker" }
  | { kind: "not_offered" }
  | { kind: "not_connected" }
  | { kind: "reconnect"; connectionId: string | null }
  | { kind: "waiting"; link: string; blocked: boolean; reconnect: boolean }
  | { kind: "pending_install"; proposalIds: string[] }
  | {
      kind: "connected";
      connectionId: string | null;
      /** Where this account is managed (GitHub: its page on Sources, where it is disconnected). */
      manageHref?: string;
    };

/**
 * The ONE view of a provider's account. Order matters and each step says why:
 *   1. a sign-in in progress is what the person is doing now;
 *   2. a read in flight or a failed read decides nothing (a failed read is
 *      never "no broker" and never "not connected");
 *   3. no broker configured, then a broker that does not offer it: nothing to
 *      connect to, said plainly;
 *   4. the provider's own row.
 */
export function providerConnectView(input: {
  read: ProvidersRead;
  providerId: string;
  wait: ConnectWait;
  cardState?: CardConnectionState;
}): ProviderConnectView {
  const { read, providerId, wait, cardState } = input;
  if (wait.phase === "waiting") {
    return {
      kind: "waiting",
      link: wait.link,
      blocked: wait.blocked,
      reconnect: wait.reconnect,
    };
  }
  if (read.state === "loading") return { kind: "loading" };
  if (read.state === "failed") return { kind: "failed" };
  const { answer } = read;
  if (answer.configured === false) return { kind: "no_broker" };
  if (answer.nangoStatus === "error") return { kind: "failed" };
  const row = findProviderRow(answer.providers, providerId);
  if (!row) return { kind: "not_offered" };
  if (row.pendingInstall && row.pendingInstall.proposalIds.length > 0) {
    return {
      kind: "pending_install",
      proposalIds: row.pendingInstall.proposalIds,
    };
  }
  // The card still says expired until it is read again: a reconnect this page
  // just saw land is not drawn as expired meanwhile.
  const justConnected = wait.phase === "idle" && wait.note === "connected";
  if (cardState === "expired" && !justConnected) {
    return { kind: "reconnect", connectionId: row.connectionId ?? null };
  }
  if (row.connected) {
    return { kind: "connected", connectionId: row.connectionId ?? null };
  }
  return { kind: "not_connected" };
}

/** Whether this view's next move is to start a sign-in, and which verb. */
export function connectActionOf(
  view: ProviderConnectView
): "connect" | "reconnect" | null {
  if (view.kind === "not_connected") return "connect";
  if (view.kind === "reconnect") return "reconnect";
  return null;
}

/** Whether the person can disconnect from this view (a listed connection). */
export function disconnectableId(view: ProviderConnectView): string | null {
  return view.kind === "connected" || view.kind === "reconnect"
    ? view.connectionId
    : null;
}

/** Two names of one service (`gmail`, `google-mail`), by the marks' door. */
export function sameService(a: string, b: string): boolean {
  if (a === b) return true;
  const id = normalizeServiceId(a);
  return Boolean(id) && id === normalizeServiceId(b);
}

/**
 * The provider row a service names. The pod's rows are the broker's keys
 * (`google-mail`); Synap AI and a link may say the service's id (`gmail`).
 * The exact key first, else the one service both name through the
 * service-marks door (`normalizeServiceId`: an id or any of its aliases).
 */
export function findProviderRow<T extends { id: string }>(
  rows: readonly T[],
  service: string
): T | undefined {
  const exact = rows.find((r) => r.id === service);
  if (exact) return exact;
  const want = normalizeServiceId(service);
  if (!want) return undefined;
  return rows.find((r) => normalizeServiceId(r.id) === want);
}

/** The catalog reason for a refused sign-in start, by the pod's error code. */
export type StartRefusal =
  | "start.refused.limit"
  | "start.refused.unavailable"
  | "start.refused.ask"
  | "start.failed";

/**
 * `connectors.session` refuses with a code, and its message is the pod's
 * English (i18n.md §8: a detail, never the headline):
 *   FORBIDDEN            the plan's connected-account limit;
 *   PRECONDITION_FAILED  nothing set up to connect through, or the service
 *                        is not offered;
 *   BAD_REQUEST / NOT_FOUND / CONFLICT, with an ask: the ask no longer
 *                        matches (answered, withdrawn, another service);
 *   anything else        could not be opened, try again.
 */
export function startRefusalOf(
  code: string | null | undefined,
  withAsk: boolean
): StartRefusal {
  if (code === "FORBIDDEN") return "start.refused.limit";
  if (code === "PRECONDITION_FAILED") return "start.refused.unavailable";
  if (
    withAsk &&
    (code === "BAD_REQUEST" || code === "NOT_FOUND" || code === "CONFLICT")
  ) {
    return "start.refused.ask";
  }
  return "start.failed";
}

/** A refused disconnect: NOT_FOUND means it is already gone. */
export function disconnectRefusalOf(
  code: string | null | undefined
): "disconnect.gone" | "disconnect.failed" {
  return code === "NOT_FOUND" ? "disconnect.gone" : "disconnect.failed";
}

export { isCodeHostProvider };

/**
 * A GitHub installation's account page on Sources, where it is managed and
 * disconnected: the pod's own row href (`list-sources.ts` `hrefOf`) for the
 * `code_host:<installationId>` row.
 */
export function codeHostAccountHref(installationId: string): string {
  return `/sources/${encodeURIComponent(`code_host:${installationId}`)}`;
}

/** `preferences.codeHostConnections`' read, only what this reads. */
export type CodeHostRead =
  | { state: "loading" }
  | { state: "failed" }
  | { state: "read"; connections: readonly { installationId: string }[] };

/**
 * The view of GitHub: a verified installation listed is connected, none is
 * not connected, and a failed read is never "not connected" nor "not offered".
 */
export function codeHostConnectView(read: CodeHostRead): ProviderConnectView {
  if (read.state === "loading") return { kind: "loading" };
  if (read.state === "failed") return { kind: "failed" };
  const first = read.connections[0];
  // No Disconnect here: GitHub is disconnected from its ONE place, its
  // account page on Sources (`/sources/<store>:<id>`, the pod's `hrefOf`).
  return first
    ? {
        kind: "connected",
        connectionId: null,
        manageHref: codeHostAccountHref(first.installationId),
      }
    : { kind: "not_connected" };
}

/**
 * A refused start of the code-host connect, by the pod's codes: a Control
 * Plane without its GitHub sign-in set up answers 503 CODE_HOST_NOT_CONFIGURED
 * (tRPC SERVICE_UNAVAILABLE), said plainly; anything else could not be opened.
 */
export function codeHostStartRefusalOf(
  code: string | null | undefined,
  reasonCode: string | null | undefined
): "start.refused.codeHostNotConfigured" | "start.failed" {
  return reasonCode === "CODE_HOST_NOT_CONFIGURED" ||
    (code === "SERVICE_UNAVAILABLE" && !reasonCode)
    ? "start.refused.codeHostNotConfigured"
    : "start.failed";
}
