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
 *     connected (for a reconnect: through a connection other than the one
 *     already listed), when the person stops it, or after the pod's own life
 *     for a pending connect.
 */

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

export type ConnectNote = "connected" | "expired" | null;

export type ConnectWait =
  | { phase: "idle"; note: ConnectNote }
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
          }
        : state;
    case "start_failed":
      return state.phase === "starting" ? CONNECT_WAIT_IDLE : state;
    case "cancel":
      return CONNECT_WAIT_IDLE;
    case "tick":
      if (state.phase !== "waiting") return state;
      if (
        event.connected &&
        (!state.reconnect || isNewConnection(state, event))
      ) {
        return { phase: "idle", note: "connected" };
      }
      return event.now - state.startedAt > CONNECT_WAIT_MINUTES * 60_000
        ? { phase: "idle", note: "expired" }
        : state;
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
  | { kind: "connected"; connectionId: string | null };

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
  const row = answer.providers.find((p) => p.id === providerId);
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

// NEGCTL stubs: the fix's exports, with the behaviour before it.
export const SIGN_IN_CLOSED_GRACE_MS = 12_000;
export function findProviderRow<T extends { id: string }>(
  rows: readonly T[],
  service: string
): T | undefined {
  return rows.find((r) => r.id === service);
}
export function startRefusalOf(
  _code: string | null | undefined,
  _withAsk: boolean
): string {
  return "start.failed";
}
export function disconnectRefusalOf(_code: string | null | undefined): string {
  return "disconnect.failed";
}
