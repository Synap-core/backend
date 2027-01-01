"use client";

/**
 * Connect ONE provider account on the web (lane A3, founder 30 Nov 2026):
 * the hook that holds the connect, and the two pieces a page draws from it.
 *
 * The doors are the pod's, the same every client uses (`provider-connect-model.ts`
 * says why each is read): `connectors.providers` (is there a broker, does it
 * offer this provider, is it connected), `connectors.session` (start a
 * sign-in with whichever broker the pod has), `connectors.connections` (the
 * post-sign-in refetch that mirrors the new connection into the pod) and
 * `connectors.disconnect` (the person's own connection, through the broker).
 * Every call runs as the signed-in person (the pod's session cookie).
 *
 * The sign-in opens in a new tab, opened INSIDE the press so the browser lets
 * it through, then pointed at the broker's page once the pod hands it over;
 * nothing is registered at the broker for this origin (the broker's own page
 * finishes the OAuth). This page then waits and re-reads. A blocked tab gets
 * a link to open it by hand.
 *
 * Drawn by the capability page (`/open/capability/<id>`, where every connect
 * refusal's link lands: the header carries `ConnectProviderButton`, the body
 * `ProviderConnectSection`) and by an install proposal's setup hand-over
 * (`SetupHandOver`: the section with its button).
 */

import { Button } from "@heroui/react";
import { ArrowUpRight } from "lucide-react";
import { useEffect, useReducer, useRef, useState } from "react";
import { resolveServiceName } from "@synap-core/types/service-marks";
import { resolveStatusLabel } from "@synap-core/types/vocabulary";
import { trpc } from "../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { ConfirmModal } from "../../(admin)/components/confirm-modal";
import {
  StatusPill,
  type StatusKind,
} from "../../(admin)/components/status-pill";
import { CONNECT_POLL_MS } from "../../(admin)/review/_lib/provide-connect";
import { openSignInTab, pointSignInTab, type SignInTab } from "./sign-in";
import { safeConnectLink } from "../../(admin)/review/_lib/provide-connect";
import {
  connectFrameSources,
  parseConnectFrameTrust,
  trustedFrameOrigin,
  type ConnectFrameEvent,
  type ConnectFrameTrust,
} from "../../../lib/connect-frame";
import {
  CONNECT_WAIT_IDLE,
  connectActionOf,
  connectWaitReducer,
  disconnectRefusalOf,
  disconnectableId,
  codeHostConnectView,
  codeHostStartRefusalOf,
  findProviderRow,
  isCodeHostProvider,
  providerConnectView,
  sameService,
  startRefusalOf,
  type CardConnectionState,
  type ConnectWait,
  type ConnectWaitEvent,
  type ProviderConnectView,
  type ProvidersRead,
} from "./provider-connect-model";
import { connectT } from "./copy";
import { markCodeHostPressed } from "./code-host-return";
import { ConnectFrame } from "./connect-frame";
import { ResourceRowError } from "../../(admin)/components/resource-row";

/** Why the embedded sign-in is not drawing a sign-in now, when it is not. */
export type FrameNote = "fallback" | "error" | "closed" | "unconfirmed";

export interface ProviderConnect {
  providerId: string;
  /** The service's name, from the service-marks door. */
  service: string;
  view: ProviderConnectView;
  wait: ConnectWait;
  /** Why the last start failed, in the catalog's words (by the pod's code). */
  startError: string | null;
  /**
   * Signing in for a NEW connection to a service that may already have one
   * (another account, or a reconnect replacing one); null = the plain connect.
   */
  fresh?: {
    replaces: string | null;
    /** Accounts connected now; null while unread. */
    count: number | null;
    failed: boolean;
    retry: () => void;
  } | null;
  /**
   * The broker's sign-in drawn in a frame (a person who came from an app),
   * while the wait lasts. `ready`: it said so; until then a loading line.
   */
  frame: { src: string; origin: string; ready: boolean } | null;
  frameNote: FrameNote | null;
  /** The frame spoke (already filtered to its origin and window). */
  onFrameEvent: (event: ConnectFrameEvent) => void;
  /** The frame did not say `ready` in time: today's flow, a link to open. */
  onFrameTimeout: () => void;
  /** Ask the pod again after an unconfirmed `connect`. */
  checkFrame: () => void;
  connect: () => void;
  stopWaiting: () => void;
  retry: () => void;
  disconnect: {
    /** The listed connection, when there is one to disconnect. */
    connectionId: string | null;
    confirming: boolean;
    pending: boolean;
    error: string | null;
    ask: () => void;
    cancel: () => void;
    confirm: () => void;
  };
}

/** A refused start, as `connectors.session`'s error carries it. */
export interface SignInRefusal {
  message: string;
  data?: { code?: string | null } | null;
}

/** An owed `provide` (connection) ask the new connection answers. */
export interface ConnectAnswerFor {
  sessionId: string;
  expectedLabel: string;
  askFingerprint: string;
}

/**
 * The ONE web start of a sign-in (`connectors.session`): a tab opened inside
 * the press, pointed at the broker's page once the pod answers (`sign-in.ts`).
 * `answerFor`: the pod answers that ask itself when the connection appears,
 * wherever the sign-in finished. Every web connect starts here; nothing else
 * calls `connectors.session` or opens a sign-in tab.
 */
export function useStartSignIn() {
  const session = trpc.connectors.session.useMutation();
  function start(
    input: {
      providerId: string;
      answerFor?: ConnectAnswerFor;
      /** A reconnect: the broker connection this sign-in replaces. */
      replaces?: string;
      /** Drawn in a frame on this page: no tab is opened. */
      inFrame?: boolean;
    },
    on: {
      /** `tab`: the sign-in tab, for the wait to notice it closed. */
      opened: (p: {
        link: string;
        blocked: boolean;
        tab: SignInTab | null;
      }) => void;
      /** The pod answered with no web address to open. */
      noLink: () => void;
      /** The pod refused: its tRPC error (`message`, `data.code`). */
      refused: (err: SignInRefusal) => void;
    }
  ) {
    const tab: SignInTab | null = input.inFrame
      ? null
      : openSignInTab((url, target) => window.open(url, target));
    session.mutate(
      {
        providerId: input.providerId,
        ...(input.answerFor ? { answerFor: input.answerFor } : {}),
        ...(input.replaces ? { replaces: input.replaces } : {}),
      },
      {
        onSuccess: (data) => {
          if (input.inFrame) {
            // No tab: the page decides frame or link (`blocked`: no tab here).
            const link = safeConnectLink(data.connectLink);
            if (link) on.opened({ link, blocked: true, tab: null });
            else on.noLink();
            return;
          }
          const pointed = pointSignInTab(tab, data.connectLink);
          if (pointed.ok) on.opened({ ...pointed, tab });
          else on.noLink();
        },
        onError: (err) => {
          tab?.close();
          on.refused(err);
        },
      }
    );
  }
  // Named, not inlined: `exit-door.test.ts` reads "Pending: x." as a dead
  // control naming a missing procedure.
  const isPending = session.isPending;
  return { start, isPending };
}

/**
 * The connect of `providerId` (an integration key, e.g. `google`), or null
 * when there is none to connect. Its reads run only for a provider.
 * `onChange` runs once the account is connected or disconnected, for the
 * page to re-read what depends on it (a capability card, a proposal's setup).
 * On a connect it carries the broker connection the wait saw land, when known.
 */
export function useProviderConnect(
  providerId: string | null,
  options: {
    cardState?: CardConnectionState;
    onChange?: (connectionId?: string | null) => void;
    /** An owed ask the new connection answers (the Add a source step). */
    answerFor?: ConnectAnswerFor | null;
    /** Add another account: done only when a NEW connection id appears. */
    add?: boolean;
    /** Reconnect this broker connection alone; done the same way. */
    replaces?: string | null;
    /**
     * A person who came from an app: draw the broker's sign-in in a frame
     * here when the pod trusts its host (`lib/connect-frame.ts`), so the
     * sign-in ends on this page and sends them back. Else today's tab.
     */
    frame?: boolean;
  } = {}
): ProviderConnect | null {
  const t = connectT();
  const utils = trpc.useUtils();
  // GitHub is not a broker account: it connects through the Control Plane's
  // verified code-host connection (`isCodeHostProvider`), so the broker's
  // providers are not even read for it.
  const codeHost = isCodeHostProvider(providerId);
  const providers = trpc.connectors.providers.useQuery(undefined, {
    enabled: providerId !== null && !codeHost,
    retry: false,
    staleTime: 30_000,
  });
  const codeHostRead = trpc.preferences.codeHostConnections.useQuery(
    undefined,
    { enabled: codeHost, retry: false, staleTime: 30_000 }
  );
  const codeHostStart = trpc.preferences.connectCodeHost.useMutation();
  // `providers` names one connection per service: this lists each of them.
  const fresh = Boolean(options.add || options.replaces);
  const accounts = trpc.connectors.connections.useQuery(undefined, {
    enabled: fresh && providerId !== null && !codeHost,
    retry: false,
    staleTime: 0,
  });
  /** The connection ids listed when a fresh sign-in was pressed. */
  const known = useRef<ReadonlySet<string>>(new Set());
  const signIn = useStartSignIn();
  const disconnectCall = trpc.connectors.disconnect.useMutation();
  const [wait, dispatch] = useReducer(connectWaitReducer, CONNECT_WAIT_IDLE);
  const [startError, setStartError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [disconnectError, setDisconnectError] = useState<string | null>(null);
  const onChange = useRef(options.onChange);
  onChange.current = options.onChange;
  /** The sign-in tab this page opened, read by the wait (`closed`). */
  const signInTab = useRef<SignInTab | null>(null);
  const service = providerId ? resolveServiceName(providerId) : "";
  // The embedded sign-in: the hosts the pod trusts (read once, only for a
  // person from an app), the frame itself, and what to say when it is not.
  const [frameTrust, setFrameTrust] = useState<ConnectFrameTrust | null>(null);
  const [frame, setFrame] = useState<{ src: string; origin: string } | null>(
    null
  );
  const [frameReady, setFrameReady] = useState(false);
  const [frameNote, setFrameNote] = useState<FrameNote | null>(null);
  /** A `connect` message is being confirmed by the pod's own read. */
  const frameConfirming = useRef(false);
  /**
   * The frame said `connect` in this attempt. Nango sends `close` right after
   * it, maybe before the pod has mirrored the connection: that close ends
   * nothing, the wait keeps reading until the pod sees the account.
   */
  const connectSeen = useRef(false);
  const wantFrame = Boolean(options.frame) && !codeHost;
  useEffect(() => {
    if (!wantFrame) return;
    let live = true;
    void fetch("/api/connect-frame", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (live)
          setFrameTrust(parseConnectFrameTrust(json, window.location.origin));
      })
      // empty-ok: no answer means no frame; the page keeps the tab it always had
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [wantFrame]);
  const framed =
    frameTrust !== null && connectFrameSources(frameTrust).length > 0;

  /** One read of the account as the pod sees it, shaped as a wait's tick. */
  async function checkNow(
    stopped: () => boolean = () => false
  ): Promise<Extract<ConnectWaitEvent, { type: "tick" }> | null> {
    if (!providerId) return null;
    // empty-ok: a nudge for the pod to mirror the new connection; the providers re-read below is the answer, and its failure is a tick, never "connected"
    const listed = await utils.connectors.connections
      .fetch(undefined, { staleTime: 0 })
      .catch(() => undefined);
    if (stopped()) return null;
    const again = await providers.refetch();
    if (stopped()) return null;
    // A failed re-read decides nothing but the wait's age: it ticks as not
    // connected, so a read that keeps failing still ends the wait in time.
    const row =
      again.error || !again.data
        ? undefined
        : findProviderRow(again.data.providers, providerId);
    // A fresh sign-in: the service already reads connected, so only a
    // connection that was not listed at the press proves it.
    const added = fresh
      ? listed?.find(
          (c) =>
            sameService(c.provider, row?.id ?? providerId) &&
            !known.current.has(c.connectionId)
        )
      : undefined;
    return {
      type: "tick",
      now: Date.now(),
      connected: fresh ? Boolean(added) : Boolean(row?.connected),
      connectionId: added?.connectionId ?? row?.connectionId ?? null,
      // Connected at the broker, its install waiting on an approval: the
      // sign-in is done (the pod reads this row `connected: false`).
      pendingInstall:
        (!fresh || Boolean(added)) &&
        (row?.pendingInstall?.proposalIds.length ?? 0) > 0,
      tabClosed: signInTab.current?.closed === true,
    };
  }
  const check = useRef(checkNow);
  check.current = checkNow;

  useEffect(() => {
    if (providers.error) redirectToLoginIfUnauthorized(providers.error);
  }, [providers.error]);
  useEffect(() => {
    if (codeHostRead.error) redirectToLoginIfUnauthorized(codeHostRead.error);
  }, [codeHostRead.error]);

  // The wait: ask the pod to look for the new connection (the post-sign-in
  // refetch notices it), then re-read this provider. One tick at a time,
  // however slow the pod is.
  const waiting = wait.phase === "waiting";
  useEffect(() => {
    if (!waiting || !providerId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      const event = await check.current(() => stopped);
      if (stopped || !event) return;
      dispatch(event);
      timer = setTimeout(() => void tick(), CONNECT_POLL_MS);
    };
    timer = setTimeout(() => void tick(), CONNECT_POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
    // `utils` and `providers.refetch` are stable for the life of the wait.
  }, [waiting, providerId]);

  const justConnected = wait.phase === "idle" && wait.note === "connected";
  const landed =
    wait.phase === "idle" && wait.note === "connected"
      ? (wait.connectionId ?? null)
      : null;
  useEffect(() => {
    if (justConnected) onChange.current?.(landed);
    // `landed` is read with the move that set `justConnected`.
  }, [justConnected]);

  if (!providerId) return null;

  const read: ProvidersRead = providers.error
    ? { state: "failed" }
    : providers.data
      ? { state: "read", answer: providers.data }
      : { state: "loading" };
  const view = codeHost
    ? codeHostConnectView(
        codeHostRead.error
          ? { state: "failed" }
          : codeHostRead.data
            ? { state: "read", connections: codeHostRead.data.connections }
            : { state: "loading" }
      )
    : providerConnectView({
        read,
        providerId,
        wait,
        cardState: options.cardState ?? null,
      });
  const connectionId = disconnectableId(view);
  // The row the pod lists for this service: its key is what the broker
  // starts a sign-in for (`gmail` asked, `google-mail` listed).
  const rowId =
    (providers.data
      ? findProviderRow(providers.data.providers, providerId)?.id
      : undefined) ?? providerId;

  function connect() {
    if (!providerId || wait.phase === "starting" || wait.phase === "waiting")
      return;
    // Without the list as it is now, a new connection cannot be told apart.
    if (fresh && !codeHost && !accounts.data) return;
    known.current = new Set(accounts.data?.map((c) => c.connectionId));
    setStartError(null);
    setFrame(null);
    setFrameReady(false);
    setFrameNote(null);
    frameConfirming.current = false;
    connectSeen.current = false;
    const reconnect = view.kind === "reconnect";
    const baseline = reconnect ? view.connectionId : null;
    dispatch({ type: "start" });
    signInTab.current = null;
    if (codeHost) {
      // GitHub's authorize page, top-level: the Control Plane's confirm page
      // brings the person back to pod admin (`/admin/code-host`).
      // `returnTo`: the page this was opened from (the pod allow-lists it).
      const returnTo = `${window.location.pathname}${window.location.search}`;
      codeHostStart.mutate(
        { returnTo },
        {
          onSuccess: (res) => {
            // The page that pressed this is gone when the person comes back:
            // the mark tells the connect step it is the return.
            markCodeHostPressed();
            window.location.assign(res.authorizeUrl);
          },
          onError: (err) => {
            dispatch({ type: "start_failed" });
            if (redirectToLoginIfUnauthorized(err)) return;
            const data = err.data as { code?: string; reasonCode?: unknown };
            setStartError(
              t(
                codeHostStartRefusalOf(
                  data?.code,
                  typeof data?.reasonCode === "string" ? data.reasonCode : null
                ),
                { service }
              )
            );
          },
        }
      );
      return;
    }
    signIn.start(
      {
        providerId: rowId,
        ...(options.answerFor ? { answerFor: options.answerFor } : {}),
        ...(options.replaces ? { replaces: options.replaces } : {}),
        ...(wantFrame && framed ? { inFrame: true } : {}),
      },
      {
        opened: ({ link, blocked, tab }) => {
          if (wantFrame && framed && !tab) {
            // No tab was opened: the frame, when the link's host is one the
            // pod trusts; else the link to open by hand (today's flow).
            const origin = trustedFrameOrigin(link, frameTrust!);
            signInTab.current = null;
            if (origin) setFrame({ src: link, origin });
            else setFrameNote("fallback");
            dispatch({
              type: "started",
              now: Date.now(),
              link,
              blocked: !origin,
              reconnect,
              baseline,
            });
            return;
          }
          signInTab.current = blocked ? null : tab;
          dispatch({
            type: "started",
            now: Date.now(),
            link,
            blocked,
            reconnect,
            baseline,
          });
        },
        noLink: () => {
          dispatch({ type: "start_failed" });
          setStartError(t("start.failed", { service }));
        },
        refused: (err) => {
          dispatch({ type: "start_failed" });
          if (redirectToLoginIfUnauthorized(err)) return;
          // The pod's code, never its English (i18n.md §8): a plan's limit,
          // nothing set up to connect through, an ask that no longer holds.
          setStartError(
            t(startRefusalOf(err.data?.code, Boolean(options.answerFor)), {
              service,
            })
          );
        },
      }
    );
  }

  /**
   * `connect` from the frame proves nothing by itself: the pod's own read
   * does. Confirmed ends the wait (the page goes back to the app); else the
   * page says so and the wait keeps reading.
   */
  async function confirmFrameConnect() {
    if (frameConfirming.current) return;
    frameConfirming.current = true;
    try {
      const event = await check.current();
      if (!event) return;
      const after = connectWaitReducer(wait, event);
      if (after.phase === "idle" && after.note === "connected") {
        dispatch(event);
      } else {
        setFrameNote("unconfirmed");
      }
    } finally {
      frameConfirming.current = false;
    }
  }

  function onFrameEvent(event: ConnectFrameEvent) {
    if (wait.phase !== "waiting") return;
    if (event.type === "ready") {
      setFrameReady(true);
    } else if (event.type === "connect") {
      setFrameReady(true);
      setFrameNote(null);
      connectSeen.current = true;
      void confirmFrameConnect();
    } else if (event.type === "close" && connectSeen.current) {
      // After a `connect`, a close is the broker's own goodbye, not a refusal.
    } else if (!frameConfirming.current) {
      // `error` and `close`: the sign-in did not finish. Back to the start,
      // with a word and the Connect button to try again.
      dispatch({ type: "cancel" });
      setFrameNote(event.type === "error" ? "error" : "closed");
    }
  }

  /** No `ready` in time: today's flow, the link to open in a tab by hand. */
  function onFrameTimeout() {
    if (wait.phase !== "waiting" || !frame) return;
    const link = wait.link;
    const { reconnect, baseline } = wait;
    dispatch({ type: "cancel" });
    dispatch({ type: "start" });
    dispatch({
      type: "started",
      now: Date.now(),
      link,
      blocked: true,
      reconnect,
      baseline,
    });
    setFrame(null);
    setFrameNote("fallback");
  }

  function confirmDisconnect() {
    if (!connectionId) return;
    setDisconnectError(null);
    disconnectCall.mutate(
      { connectionId },
      {
        onSuccess: () => {
          setConfirming(false);
          void providers.refetch();
          onChange.current?.();
        },
        onError: (err) => {
          setConfirming(false);
          if (redirectToLoginIfUnauthorized(err)) return;
          const reason = disconnectRefusalOf(err.data?.code);
          setDisconnectError(t(reason, { service }));
          // Already gone: read the account again, so the page shows it so.
          if (reason === "disconnect.gone") void providers.refetch();
        },
      }
    );
  }

  return {
    providerId,
    service,
    view,
    wait,
    startError,
    fresh: fresh
      ? {
          replaces: options.replaces ?? null,
          count: codeHost
            ? (codeHostRead.data?.connections.length ?? null)
            : (accounts.data?.filter((c) => sameService(c.provider, rowId))
                .length ?? null),
          failed: !codeHost && Boolean(accounts.error),
          retry: () => void accounts.refetch(),
        }
      : null,
    frame:
      frame && wait.phase === "waiting"
        ? { ...frame, ready: frameReady }
        : null,
    frameNote,
    onFrameEvent,
    onFrameTimeout,
    checkFrame: () => void confirmFrameConnect(),
    connect,
    stopWaiting: () => {
      dispatch({ type: "cancel" });
      // A reconnect this page cannot see land: read the account again.
      if (wait.phase === "waiting" && wait.reconnect) {
        void providers.refetch();
        onChange.current?.();
      }
    },
    retry: () => void (codeHost ? codeHostRead.refetch() : providers.refetch()),
    disconnect: {
      connectionId,
      confirming,
      pending: disconnectCall.isPending,
      error: disconnectError,
      ask: () => {
        setDisconnectError(null);
        setConfirming(true);
      },
      cancel: () => setConfirming(false),
      confirm: confirmDisconnect,
    },
  };
}

/**
 * The one next move, "Connect <service>" or "Reconnect <service>", when the
 * view has one; nothing otherwise (an action that cannot apply is absent).
 */
export function ConnectProviderButton({
  connect,
  size = "sm",
}: {
  connect: ProviderConnect;
  /** `md` where it is the page's one primary action (44px, beside Back). */
  size?: "sm" | "md";
}) {
  const t = connectT();
  const fresh = connect.fresh;
  // A fresh sign-in is offered on a connected account too.
  const action = fresh
    ? fresh.replaces
      ? "reconnect"
      : fresh.count
        ? "connect.another"
        : "connect"
    : connectActionOf(connect.view);
  if (!action) return null;
  return (
    <Button
      size={size}
      color="primary"
      radius="md"
      className={size === "md" ? "min-h-11 self-start" : undefined}
      data-connect-provider={connect.providerId}
      isLoading={connect.wait.phase === "starting"}
      onPress={connect.connect}
    >
      {t(action, { service: connect.service })}
    </Button>
  );
}

/** The state mark of the account: colour + word, never a sentence. */
export function connectMark(
  view: ProviderConnectView
): { kind: StatusKind; label: string } | null {
  const t = connectT();
  switch (view.kind) {
    case "loading":
      return null;
    case "failed":
      return { kind: "unknown", label: t("failed.mark") };
    case "no_broker":
      return { kind: "unknown", label: t("noBroker.mark") };
    case "not_offered":
      return { kind: "unknown", label: t("notOffered.mark") };
    case "not_connected":
      return { kind: "down", label: resolveStatusLabel("not_connected") };
    case "reconnect":
      return { kind: "down", label: resolveStatusLabel("expired") };
    case "waiting":
      return { kind: "unknown", label: t("waiting.mark") };
    case "pending_install":
      return { kind: "stale", label: t("pending.mark") };
    case "connected":
      return { kind: "healthy", label: resolveStatusLabel("connected") };
  }
}

const LINE = "type-caption text-foreground";
const WHY = "type-meta leading-relaxed text-foreground/65";
const DOOR =
  "inline-flex items-center gap-1 type-meta font-medium text-primary underline-offset-2 hover:underline";

/**
 * The account section: its mark, one line on where it stands, and the move
 * that fits it. `withAction` draws the Connect button here (a page whose
 * header does not carry it); `viewerIsPodAdmin` decides whether "no broker"
 * and "not offered" tell the pod admin what to do, or say who does.
 */
export function ProviderConnectSection({
  connect,
  withAction = false,
  viewerIsPodAdmin = false,
  withHeading = true,
  actionSize = "sm",
  backToApp,
}: {
  connect: ProviderConnect;
  /**
   * A person who came from an app: the way back to it without connecting
   * (`failed`: the pod would not name where; the person can try again).
   */
  backToApp?: { go: () => void; failed: boolean };
  withAction?: boolean;
  viewerIsPodAdmin?: boolean;
  /** False where the page's own title already names the account. */
  withHeading?: boolean;
  /** The Connect button's size (`md` where it is the page's primary). */
  actionSize?: "sm" | "md";
}) {
  const t = connectT();
  const { view, service } = connect;
  const mark = connectMark(view);
  return (
    <section
      data-provider-connect={view.kind}
      aria-label={t("title")}
      aria-busy={view.kind === "loading" ? true : undefined}
      className="flex flex-col gap-2"
    >
      {(withHeading || mark) && (
        <div className="flex flex-wrap items-center gap-2">
          {withHeading && (
            <h2 className="type-caption font-medium text-foreground">
              {t("title")}
            </h2>
          )}
          {mark && <StatusPill kind={mark.kind} label={mark.label} />}
        </div>
      )}
      <SectionBody
        connect={connect}
        withAction={withAction}
        actionSize={actionSize}
        viewerIsPodAdmin={viewerIsPodAdmin}
      />
      {connect.startError && view.kind !== "waiting" && (
        <p className="type-meta text-status-down" role="alert">
          {connect.startError}
        </p>
      )}
      {connect.wait.phase === "idle" &&
        connect.wait.note === "expired" &&
        (view.kind !== "connected" || connect.fresh) && (
          <p className={WHY} role="status">
            {t("note.expired", { service })}
          </p>
        )}
      {connect.wait.phase === "idle" &&
        connect.wait.note === "closed" &&
        (view.kind !== "connected" || connect.fresh) && (
          <p className={WHY} role="status">
            {t("note.closed", { service })}
          </p>
        )}
      <FrameNotes connect={connect} backToApp={backToApp} />
      {connect.disconnect.error && (
        <p className="type-meta text-status-down" role="alert">
          {connect.disconnect.error}
        </p>
      )}
      <ConfirmModal
        isOpen={connect.disconnect.confirming}
        onClose={connect.disconnect.cancel}
        onConfirm={connect.disconnect.confirm}
        title={t("disconnect.title", { service })}
        consequence={t("disconnect.consequence", { service })}
        confirmLabel={t("disconnect")}
        isPending={connect.disconnect.pending}
      />
    </section>
  );
}

/**
 * What the embedded sign-in says when it is not simply drawing: the word, the
 * move that fits (check again, open by hand is the waiting view's own link),
 * and always the way back to the app.
 */
function FrameNotes({
  connect,
  backToApp,
}: {
  connect: ProviderConnect;
  backToApp?: { go: () => void; failed: boolean };
}) {
  const t = connectT();
  const { service, frameNote: note } = connect;
  const showing = connect.frame !== null;
  if (!backToApp || (!note && !showing)) {
    return note ? (
      <p className={WHY} role="status">
        {t(`frame.${note}`, { service })}
      </p>
    ) : null;
  }
  return (
    <div className="flex flex-col gap-2">
      {note && (
        <p
          className={note === "fallback" ? WHY : "type-meta text-status-down"}
          role={note === "fallback" ? "status" : "alert"}
        >
          {t(`frame.${note}`, { service })}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {note === "unconfirmed" && (
          <Button
            size="sm"
            variant="flat"
            radius="md"
            data-connect-frame-check=""
            onPress={connect.checkFrame}
          >
            {t("frame.check")}
          </Button>
        )}
        <Button
          size="sm"
          variant="light"
          radius="md"
          data-connect-frame-back=""
          onPress={backToApp.go}
        >
          {t("frame.back")}
        </Button>
      </div>
      {backToApp.failed && (
        <p className="type-meta text-status-down" role="alert">
          {t("frame.backFailed")}
        </p>
      )}
    </div>
  );
}

function SectionBody({
  connect,
  withAction,
  actionSize,
  viewerIsPodAdmin,
}: {
  connect: ProviderConnect;
  withAction: boolean;
  actionSize: "sm" | "md";
  viewerIsPodAdmin: boolean;
}) {
  const t = connectT();
  const { view, service } = connect;
  const button = withAction ? (
    <ConnectProviderButton connect={connect} size={actionSize} />
  ) : null;
  const disconnect = connect.disconnect.connectionId ? (
    <Button
      size="sm"
      variant="flat"
      color="danger"
      radius="md"
      data-disconnect-provider={connect.providerId}
      isDisabled={connect.disconnect.pending}
      onPress={connect.disconnect.ask}
    >
      {t("disconnect")}
    </Button>
  ) : null;
  const fresh = connect.fresh;
  if (
    fresh &&
    (view.kind === "connected" ||
      view.kind === "not_connected" ||
      view.kind === "reconnect")
  ) {
    if (fresh.failed) {
      return (
        <ResourceRowError
          compact
          message={t("failed.line", { service })}
          onRetry={fresh.retry}
        />
      );
    }
    if (fresh.count === null) {
      return (
        <span className="h-4 w-56 animate-pulse rounded bg-foreground/[0.08]" />
      );
    }
    return (
      <>
        {fresh.count > 0 && (
          <p className={LINE}>
            {fresh.count === 1
              ? t("accounts.one")
              : t("accounts.many", { n: fresh.count })}
          </p>
        )}
        {button}
      </>
    );
  }
  switch (view.kind) {
    case "loading":
      return (
        <span className="h-4 w-56 animate-pulse rounded bg-foreground/[0.08]" />
      );
    case "failed":
      return (
        <ResourceRowError
          compact
          message={t("failed.line", { service })}
          onRetry={connect.retry}
        />
      );
    case "no_broker":
      return (
        <>
          <p className={LINE}>{t("noBroker.line")}</p>
          <p className={WHY}>
            {t("noBroker.why", { service })}{" "}
            {!viewerIsPodAdmin && t("noBroker.who")}
          </p>
        </>
      );
    case "not_offered":
      return (
        <>
          <p className={LINE}>{t("notOffered.line", { service })}</p>
          <p className={WHY}>
            {viewerIsPodAdmin
              ? t("notOffered.admin", { service })
              : t("notOffered.member")}
          </p>
        </>
      );
    case "not_connected":
      return (
        <>
          <p className={WHY}>
            {t(
              isCodeHostProvider(connect.providerId)
                ? "codeHost.notConnected.why"
                : "notConnected.why",
              { service }
            )}
          </p>
          {button}
        </>
      );
    case "reconnect":
      return (
        <>
          <p className={WHY}>{t("reconnect.why", { service })}</p>
          {(button || disconnect) && (
            <div className="flex flex-wrap items-center gap-2">
              {button}
              {disconnect}
            </div>
          )}
        </>
      );
    case "waiting":
      if (connect.frame) {
        return (
          <div className="flex flex-col gap-2" data-connect-framed="">
            <p className={WHY} role="status" aria-live="polite">
              {t(connect.frame.ready ? "frame.why" : "frame.loading", {
                service,
              })}
            </p>
            <ConnectFrame
              src={connect.frame.src}
              origin={connect.frame.origin}
              title={t("frame.title", { service })}
              onEvent={connect.onFrameEvent}
              onTimeout={connect.onFrameTimeout}
            />
            <Button
              size="sm"
              variant="flat"
              radius="md"
              className="self-start"
              data-connect-stop=""
              onPress={connect.stopWaiting}
            >
              {t("waiting.stop")}
            </Button>
          </div>
        );
      }
      return (
        <div role="status" aria-live="polite" className="flex flex-col gap-2">
          <p className={LINE}>
            {t(connect.fresh ? "waiting.lineNew" : "waiting.line", { service })}
          </p>
          <p className={WHY}>
            {t(view.reconnect ? "waiting.whyReconnect" : "waiting.why", {
              service,
            })}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            {view.blocked && (
              <a
                href={view.link}
                target="_blank"
                rel="noopener noreferrer"
                className={DOOR}
              >
                {t("waiting.open", { service })}
                <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
              </a>
            )}
            {/* The Connect button that was pressed is gone: focus lands
                here, not on the page body (S7). */}
            <Button
              size="sm"
              variant="flat"
              radius="md"
              autoFocus
              data-connect-stop=""
              onPress={connect.stopWaiting}
            >
              {t(view.reconnect ? "waiting.done" : "waiting.stop")}
            </Button>
          </div>
        </div>
      );
    case "pending_install":
      return (
        <>
          <p className={WHY}>{t("pending.line", { service })}</p>
          {view.proposalIds[0] && (
            <a
              href={`/proposal/${encodeURIComponent(view.proposalIds[0])}`}
              className={`${DOOR} self-start`}
            >
              {t("pending.door")}
            </a>
          )}
        </>
      );
    case "connected":
      return (
        <>
          <p className={LINE}>{t("connected.line", { service })}</p>
          {disconnect && <div>{disconnect}</div>}
          {view.manageHref && (
            <a href={view.manageHref} className={`${DOOR} self-start`}>
              {t("connected.manage", { service })}
            </a>
          )}
        </>
      );
  }
}
