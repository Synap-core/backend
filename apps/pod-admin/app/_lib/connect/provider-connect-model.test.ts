/**
 * The web connect of one provider account (lane A3): the ONE view of the
 * account, read from the pod's answers only, and the wait between opening the
 * broker's sign-in and the account reading connected.
 *
 * Each row below rules a wrong rule OUT (guards-and-tests: a fixture row that
 * no candidate rule disagrees on is decoration):
 *   - a failed read is never "no broker" and never "not connected";
 *   - "no broker" needs the pod to SAY so (`configured: false`), an empty
 *     list from a broker is "not offered";
 *   - an expired account (the card's word) is a reconnect even while the
 *     providers door still lists it as connected;
 *   - a reconnect's wait does not end on the connection that was already
 *     listed.
 */
import { describe, expect, it } from "vitest";
import {
  CONNECT_WAIT_IDLE,
  connectActionOf,
  connectWaitReducer,
  disconnectableId,
  providerConnectView,
  type ConnectWait,
  type ProvidersRead,
} from "./provider-connect-model";
import { CONNECT_WAIT_MINUTES } from "../../(admin)/review/_lib/provide-connect";

const read = (
  providers: Array<Record<string, unknown>>,
  extra: Record<string, unknown> = {}
): ProvidersRead => ({
  state: "read",
  answer: {
    configured: true,
    nangoStatus: "ok",
    providers: providers as never,
    ...extra,
  },
});

const view = (
  r: ProvidersRead,
  more: Partial<Parameters<typeof providerConnectView>[0]> = {}
) =>
  providerConnectView({
    read: r,
    providerId: "google",
    wait: CONNECT_WAIT_IDLE,
    ...more,
  });

describe("providerConnectView — where the account stands", () => {
  it("a read in flight decides nothing", () => {
    expect(view({ state: "loading" })).toEqual({ kind: "loading" });
  });

  it("a failed read is a failed read: never 'no broker', never 'not connected'", () => {
    expect(view({ state: "failed" })).toEqual({ kind: "failed" });
    // A configured broker that faulted.
    expect(view(read([], { nangoStatus: "error" }))).toEqual({
      kind: "failed",
    });
  });

  it("'no broker' only when the pod says none is configured", () => {
    expect(view(read([], { configured: false }))).toEqual({
      kind: "no_broker",
    });
    // A broker with no integration is a broker: this provider is not offered.
    expect(view(read([]))).toEqual({ kind: "not_offered" });
    // An older pod that does not say: never claimed as "no broker".
    expect(view(read([], { configured: undefined }))).toEqual({
      kind: "not_offered",
    });
  });

  it("a broker that does not declare this provider: not offered", () => {
    expect(view(read([{ id: "github", connected: true }]))).toEqual({
      kind: "not_offered",
    });
  });

  it("declared and not connected: the next move is Connect", () => {
    const v = view(read([{ id: "google", connected: false }]));
    expect(v).toEqual({ kind: "not_connected" });
    expect(connectActionOf(v)).toBe("connect");
    expect(disconnectableId(v)).toBeNull();
  });

  it("connected: no Connect, Disconnect on its listed connection", () => {
    const v = view(
      read([{ id: "google", connected: true, connectionId: "conn-1" }])
    );
    expect(v).toEqual({ kind: "connected", connectionId: "conn-1" });
    expect(connectActionOf(v)).toBeNull();
    expect(disconnectableId(v)).toBe("conn-1");
  });

  it("expired on the card, still listed by the door: Reconnect, and it can be disconnected", () => {
    const v = view(
      read([{ id: "google", connected: true, connectionId: "conn-1" }]),
      { cardState: "expired" }
    );
    expect(v).toEqual({ kind: "reconnect", connectionId: "conn-1" });
    expect(connectActionOf(v)).toBe("reconnect");
    expect(disconnectableId(v)).toBe("conn-1");
  });

  it("a reconnect this page just saw land is connected, though the card still says expired", () => {
    expect(
      view(
        read([{ id: "google", connected: true, connectionId: "conn-new" }]),
        {
          cardState: "expired",
          wait: { phase: "idle", note: "connected" },
        }
      )
    ).toEqual({ kind: "connected", connectionId: "conn-new" });
  });

  it("connected but its tools wait on an approval: not 'connected', a door to the approval", () => {
    expect(
      view(
        read([
          {
            id: "google",
            connected: false,
            pendingInstall: { proposalIds: ["p-1"] },
          },
        ])
      )
    ).toEqual({ kind: "pending_install", proposalIds: ["p-1"] });
  });

  it("while the sign-in is open, that is what the page says, whatever the read", () => {
    const wait: ConnectWait = {
      phase: "waiting",
      startedAt: 0,
      link: "https://connect.example/x",
      blocked: true,
      reconnect: false,
      baseline: null,
    };
    expect(view({ state: "failed" }, { wait })).toEqual({
      kind: "waiting",
      link: "https://connect.example/x",
      blocked: true,
      reconnect: false,
    });
  });
});

describe("connectWaitReducer — the wait for the sign-in", () => {
  /** A connect, or a reconnect from `baseline` (`undefined` = a connect). */
  const started = (baseline?: string | null): ConnectWait =>
    connectWaitReducer(
      connectWaitReducer(CONNECT_WAIT_IDLE, { type: "start" }),
      {
        type: "started",
        now: 1_000,
        link: "https://connect.example/x",
        blocked: false,
        reconnect: baseline !== undefined,
        baseline: baseline ?? null,
      }
    );

  it("start → starting → waiting; a refused start goes back to idle", () => {
    const starting = connectWaitReducer(CONNECT_WAIT_IDLE, { type: "start" });
    expect(starting).toEqual({ phase: "starting" });
    expect(connectWaitReducer(starting, { type: "start_failed" })).toEqual(
      CONNECT_WAIT_IDLE
    );
    expect(started()).toMatchObject({ phase: "waiting", startedAt: 1_000 });
  });

  it("ends when the provider reads connected", () => {
    expect(
      connectWaitReducer(started(), {
        type: "tick",
        now: 5_000,
        connected: true,
        connectionId: "conn-new",
      })
    ).toEqual({ phase: "idle", note: "connected" });
  });

  it("goes on while it does not", () => {
    const s = started();
    expect(
      connectWaitReducer(s, {
        type: "tick",
        now: 5_000,
        connected: false,
        connectionId: null,
      })
    ).toBe(s);
  });

  it("a reconnect does not end on the connection that was already listed", () => {
    const s = started("conn-old");
    expect(
      connectWaitReducer(s, {
        type: "tick",
        now: 5_000,
        connected: true,
        connectionId: "conn-old",
      })
    ).toBe(s);
    expect(
      connectWaitReducer(s, {
        type: "tick",
        now: 9_000,
        connected: true,
        connectionId: "conn-new",
      })
    ).toEqual({ phase: "idle", note: "connected" });
  });

  it("a reconnect whose listed connection is unknown never ends on 'connected': the person ends it", () => {
    const s = started(null);
    expect(s).toMatchObject({ reconnect: true, baseline: null });
    for (const connectionId of ["conn-any", null]) {
      expect(
        connectWaitReducer(s, {
          type: "tick",
          now: 5_000,
          connected: true,
          connectionId,
        })
      ).toBe(s);
    }
    expect(connectWaitReducer(s, { type: "cancel" })).toEqual(
      CONNECT_WAIT_IDLE
    );
  });

  it("gives up with the pod's own life for a pending connect", () => {
    expect(
      connectWaitReducer(started(), {
        type: "tick",
        now: 1_000 + CONNECT_WAIT_MINUTES * 60_000 + 1,
        connected: false,
        connectionId: null,
      })
    ).toEqual({ phase: "idle", note: "expired" });
  });

  it("the person can stop waiting", () => {
    expect(connectWaitReducer(started(), { type: "cancel" })).toEqual(
      CONNECT_WAIT_IDLE
    );
  });
});
