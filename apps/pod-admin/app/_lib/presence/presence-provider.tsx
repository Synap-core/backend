"use client";

/**
 * The proof-of-presence dialog, mounted ONCE in `app/providers.tsx`.
 * `usePresence().prove(subject, refusal)` opens it and resolves with a
 * `{kind: "passkey"}` proof, or rejects with `PresenceDeclined` when the
 * person does not confirm. The approve doors of this folder call it when the
 * pod answers `PRESENCE_*` (`presence-model.ts`); no page opens it itself.
 *
 * The challenge is read when the dialog opens, and the passkey prompt starts
 * on the person's click: a browser runs WebAuthn only from a user gesture,
 * and the click that sent the approval was spent on the first, refused, try.
 *
 * It names what is being approved (the request's heading, derived like its
 * page through `proposalHeading` and the vocabulary door); why the browser
 * asks for Touch ID or a security key is one "Why?" away. With no passkey on
 * this pod: set up this device right here where the browser can create one,
 * else add one on the passkeys page (a new tab), or approve in Relay with
 * Face ID. Coming back to the page reads again what was done elsewhere.
 *
 * Which prompt Confirm opens follows where the person's passkeys live and
 * whether a password-manager extension took over WebAuthn in this page
 * (`planAssertion`): a device passkey goes to the browser's own prompt past
 * the extension. When a prompt does not sign, the other one is offered as a
 * button, never run on its own (a NotAllowedError is also a closed prompt).
 *
 * The recovery ladder (founder, 6 Nov 2026): a person with a 2FA app or
 * unused recovery codes may TYPE a code instead ("Use a code instead"; with
 * no passkey it opens on the code). A code is typed only here, in pod admin.
 * "I lost my passkey" opens the ONE recovery door
 * (`CONSOLE_PAGES.presenceRecovery`) in a new tab.
 *
 * "Add this device" (founder decision of 9 Nov 2026): when this browser
 * cannot prove (no passkey of this pod reaches it), "Set up this device"
 * switches the body to the device-link panel: a device the person already
 * uses approves this one, which creates its own passkey; the dialog then
 * reads a new challenge and Confirm runs again with it. A proof signed with
 * a passkey here is remembered (`rememberThisDevicePasskey`): this browser
 * holds one, so the "set up this device" offer stops.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Button,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@heroui/react";
import { Fingerprint } from "lucide-react";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@synap-core/api-types";
import { CONSOLE_PAGES } from "@synap-core/types/console";
import {
  PRESENCE_EXPIRED,
  PRESENCE_INVALID,
  PRESENCE_USED,
  type PresenceProof,
  type PresenceRefusalCode,
} from "@synap-core/types/presence";
import { trpc } from "../../../lib/trpc";
import { isUuid, readableError } from "../../../lib/format";
import {
  PasskeyCancelled,
  getPasskeyAssertion,
  isPasskeyAssertionSupported,
  isPasskeySupported,
  otherRoute,
  planAssertion,
  webauthnErrorDetail,
  webauthnTakenOver,
  type AssertionPlan,
  type PasskeyRoute,
} from "../../../lib/passkey";
import { CopyButton } from "../copy-button";
import { isProposalUndecided } from "@synap-core/types/proposals/attention";
import { proposalHeading } from "@synap-core/types/proposals/readings";
import { PASSKEYS_PATH } from "../../(admin)/settings/security/passkeys-path";
import { presenceT } from "./copy";
import { failedPromptWord, presenceDialogView } from "./dialog-model";
import { DeviceLinkPanel } from "./device-link/DeviceLinkPanel";
import { rememberThisDevicePasskey } from "./device-link/use-this-device";
import {
  PresenceDeclined,
  challengeInput,
  typedProof,
  type PresenceProgress,
  type PresenceSubject,
  type ProvePresence,
} from "./presence-model";

/** `presence.challenge`'s answer: `proposalId` names the request it signs. */
type PresenceChallenge = inferRouterOutputs<AppRouter>["presence"]["challenge"];

/** A challenge this close to its end is read again before the prompt. */
const CHALLENGE_MARGIN_MS = 15_000;

/** An up-front ask stays hidden this long; a slower read is shown, with its way out. */
const SLOW_READ_MS = 1_000;

/** A challenge read that has not answered by then has failed: Try again. */
const READ_TIMEOUT_MS = 15_000;

class ReadTimedOut extends Error {}

/** `work`, or {@link ReadTimedOut} once `ms` have passed. */
async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ReadTimedOut()), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** The ONE recovery door ("I lost my passkey"), a page of pod admin. */
const RECOVERY_PATH = CONSOLE_PAGES.presenceRecovery.path;

/** Can this person type a code here (a 2FA app, or unused recovery codes)? */
function canType(challenge: PresenceChallenge): boolean {
  return challenge.typed.totp || challenge.typed.recoveryCode;
}

interface Ask {
  subject: PresenceSubject;
  refusal: PresenceRefusalCode;
  progress?: PresenceProgress;
  /**
   * Asked before the first try (a sensitive request). The dialog opens once
   * the person can prove, or once the read is slow (`SLOW_READ_MS`): no
   * usable passkey, or a refused read, resolves null and the pod decides.
   */
  upFront: boolean;
  resolve: (proof: PresenceProof | null) => void;
  reject: (err: Error) => void;
}

type Outcome = { proof: PresenceProof | null } | { error: Error };

type Phase =
  | { kind: "reading" }
  /** The pod's own words, shown small under the headline (never the headline). */
  | {
      kind: "read-failed";
      detail: string | null;
      /** An up-front ask's first read ran out of time: Try again is still that first read. */
      mayPass?: boolean;
    }
  | {
      kind: "ready";
      challenge: PresenceChallenge;
      note: string | null;
      /** The other prompt to offer, once one did not sign. */
      fallback?: PasskeyRoute | null;
      /** The failed prompt's error, for "Copy details". */
      copyDetail?: string | null;
      /** The passkey prompt ran and did not sign: "Set up this device" is offered. */
      promptFailed?: boolean;
    }
  | { kind: "signing"; challenge: PresenceChallenge };

interface PresenceContextValue {
  prove: ProvePresence;
}

// Outside the provider (a test, an island page) nobody can prove here: the
// call goes without a proof and the pod decides, as with no usable passkey.
const PresenceContext = createContext<PresenceContextValue>({
  prove: async () => null,
});

/** The person's proof of presence, asked through the one dialog. */
export function usePresence(): PresenceContextValue {
  return useContext(PresenceContext);
}

/** Which prompt to open for this challenge's passkeys, in this page. */
function assertionPlan(challenge: PresenceChallenge): AssertionPlan {
  return planAssertion(
    // A challenge from a pod before holders: "unknown", so both prompts stay on offer.
    (challenge.passkey?.allowCredentials ?? []).map(
      (c) => c.holder ?? "unknown"
    ),
    webauthnTakenOver("get")
  );
}

/** The name of the store holding one of the person's device passkeys, else of a passkey of unknown home. */
function devicePasskeyName(challenge: PresenceChallenge): string | null {
  const credentials = challenge.passkey?.allowCredentials ?? [];
  const named = (holder: string) =>
    credentials.find((c) => c.holder === holder && c.name)?.name ?? null;
  return named("device") ?? named("unknown");
}

/**
 * May this ask offer "Set up this device"? Never while approving a new
 * device itself, nor for a passkey change (the passkeys card offers its own
 * "Approve from another device" there).
 */
function mayOfferSetUp(subject: PresenceSubject): boolean {
  return !(
    "request" in subject &&
    (subject.request.kind === "device_link" ||
      subject.request.kind === "passkey_change")
  );
}

/** Why the pod asks again, in words; null for a first ask. */
function againNote(refusal: PresenceRefusalCode): string | null {
  const t = presenceT();
  switch (refusal) {
    case PRESENCE_INVALID:
      return t("again.invalid");
    case PRESENCE_EXPIRED:
      return t("again.expired");
    case PRESENCE_USED:
      return t("again.used");
    default:
      return null;
  }
}

export function PresenceProvider({ children }: { children: ReactNode }) {
  const [ask, setAsk] = useState<Ask | null>(null);
  // One ask at a time: a second waits for the first to settle.
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const prove = useCallback<ProvePresence>(
    (subject, refusal, progress, options) => {
      const next = queue.current.then(
        () =>
          new Promise<PresenceProof | null>((resolve, reject) =>
            setAsk({
              subject,
              refusal,
              progress,
              upFront: options?.upFront === true,
              resolve,
              reject,
            })
          )
      );
      queue.current = next.catch(() => undefined);
      return next;
    },
    []
  );

  const value = useMemo(() => ({ prove }), [prove]);
  // The open ask, read by `settle` (an effect-free updater would run twice
  // in StrictMode and settle the promise from inside a render).
  const open = useRef<Ask | null>(null);
  open.current = ask;
  const settle = useCallback((outcome: Outcome) => {
    const current = open.current;
    if (!current) return;
    open.current = null;
    setAsk(null);
    if ("proof" in outcome) current.resolve(outcome.proof);
    else current.reject(outcome.error);
  }, []);

  return (
    <PresenceContext.Provider value={value}>
      {children}
      <PresenceDialog ask={ask} settle={settle} />
    </PresenceContext.Provider>
  );
}

function PresenceDialog({
  ask,
  settle,
}: {
  ask: Ask | null;
  settle: (outcome: Outcome) => void;
}) {
  const t = presenceT();
  const utils = trpc.useUtils();
  const challengeMutation = trpc.presence.challenge.useMutation();
  const readChallenge = challengeMutation.mutateAsync;
  // Each phase belongs to one ask: a new ask starts at "reading" from its
  // first render, never on the last ask's challenge.
  // `shown`: this ask has had something to show (an up-front ask stays
  // hidden while its first challenge is read).
  const [state, setState] = useState<{
    ask: Ask | null;
    phase: Phase;
    shown: boolean;
  }>({ ask: null, phase: { kind: "reading" }, shown: false });
  const mine = state.ask === ask;
  const phase: Phase = mine ? state.phase : { kind: "reading" };
  const shown = mine && state.shown;
  // What the person opened in this ask's dialog: the "Why?" and the passkey
  // tab. Each belongs to one ask, like its phase.
  // `codeMode`: the person types a code instead; `code`: what they typed.
  // `setUp`: the "Add this device" panel is the body.
  const [opened, setOpened] = useState<{
    ask: Ask | null;
    why: boolean;
    addPasskey: boolean;
    codeMode: boolean;
    code: string;
    setUp: boolean;
  }>({
    ask: null,
    why: false,
    addPasskey: false,
    codeMode: false,
    code: "",
    setUp: false,
  });
  const ours = opened.ask === ask;
  const whyOpen = ours && opened.why;
  const codeMode = ours && opened.codeMode;
  const typedCode = ours ? opened.code : "";
  const toggle = (
    part: "why" | "addPasskey" | "codeMode" | "setUp",
    value: boolean
  ) =>
    setOpened((prev) => ({
      ask,
      why: prev.ask === ask ? prev.why : false,
      addPasskey: prev.ask === ask ? prev.addPasskey : false,
      codeMode: prev.ask === ask ? prev.codeMode : false,
      code: prev.ask === ask ? prev.code : "",
      setUp: prev.ask === ask ? prev.setUp : false,
      [part]: value,
    }));
  const setTypedCode = (code: string) =>
    setOpened((prev) => ({
      ask,
      why: prev.ask === ask ? prev.why : false,
      addPasskey: prev.ask === ask ? prev.addPasskey : false,
      codeMode: true,
      code,
      setUp: false,
    }));
  // The last proof this dialog handed over was a typed code: a refusal of it
  // reopens on the code field, saying why.
  const typedLast = useRef(false);
  // The passkey prompt on screen: "Not now" closes it.
  const prompt = useRef<AbortController | null>(null);
  // The ask the latest read belongs to: a late answer of a closed ask is dropped.
  const live = useRef<Ask | null>(null);
  const setPhase = (forAsk: Ask, next: Phase) => {
    if (live.current === forAsk)
      setState((prev) => ({
        ask: forAsk,
        phase: next,
        shown: (prev.ask === forAsk && prev.shown) || next.kind !== "reading",
      }));
  };

  // Read a challenge for this ask. A ref, not an effect dependency: the
  // dialog reads once per ask, never again because a render made a new
  // function.
  // `mayPass`: an up-front ask's first read, which hands back null (no
  // proof, the pod decides) when the person cannot prove here.
  const read = useRef<
    (current: Ask, note: string | null, mayPass?: boolean) => Promise<void>
  >(async () => undefined);
  read.current = async (current: Ask, note: string | null, mayPass = false) => {
    setPhase(current, { kind: "reading" });
    try {
      const challenge = await within(
        readChallenge(challengeInput(current.subject)),
        READ_TIMEOUT_MS
      );
      if (
        mayPass &&
        (challenge.passkey === null || !isPasskeyAssertionSupported()) &&
        !canType(challenge)
      ) {
        if (live.current === current) settle({ proof: null });
        return;
      }
      setPhase(current, { kind: "ready", challenge, note });
    } catch (err) {
      const timedOut = err instanceof ReadTimedOut;
      if (mayPass && !timedOut) {
        if (live.current === current) settle({ proof: null });
        return;
      }
      // A failed read is not "no passkey": it says so, and keeps Try again.
      setPhase(current, {
        kind: "read-failed",
        detail:
          err instanceof Error && !timedOut
            ? (readableError(err.message) ?? null)
            : null,
        mayPass,
      });
    }
  };

  useEffect(() => {
    live.current = ask;
    if (!ask) return;
    const codeRefused = typedLast.current && againNote(ask.refusal) !== null;
    typedLast.current = false;
    if (codeRefused) {
      setOpened({
        ask,
        why: false,
        addPasskey: false,
        codeMode: true,
        code: "",
        setUp: false,
      });
    }
    const note = codeRefused
      ? ask.refusal === PRESENCE_INVALID
        ? presenceT()("again.code")
        : againNote(ask.refusal)
      : againNote(ask.refusal);
    void read.current(ask, note, ask.upFront);
    // Slow: the dialog shows what it waits for, and "Not now".
    const slow = setTimeout(
      () =>
        setState((prev) =>
          prev.ask === ask ? { ...prev, shown: true } : prev
        ),
      SLOW_READ_MS
    );
    return () => {
      clearTimeout(slow);
      prompt.current?.abort();
    };
  }, [ask]);

  async function submitCode(challenge: PresenceChallenge) {
    if (!ask) return;
    if (Date.parse(challenge.expiresAt) - Date.now() < CHALLENGE_MARGIN_MS) {
      await read.current(ask, t("again.expired"));
      return;
    }
    const proof = typedProof(challenge.challengeId, typedCode);
    if (!proof) return;
    typedLast.current = true;
    settle({ proof });
  }

  async function signWith(challenge: PresenceChallenge, chosen?: PasskeyRoute) {
    if (!ask || !challenge.passkey) return;
    const plan = assertionPlan(challenge);
    const route = chosen ?? plan.route;
    // Read a fresh one rather than sign a challenge about to lapse; the
    // person clicks again (the prompt needs that click).
    if (Date.parse(challenge.expiresAt) - Date.now() < CHALLENGE_MARGIN_MS) {
      await read.current(ask, t("again.expired"));
      return;
    }
    const asking = new AbortController();
    prompt.current = asking;
    setPhase(ask, { kind: "signing", challenge });
    try {
      const credential = await getPasskeyAssertion(
        challenge.passkey,
        route,
        asking.signal
      );
      // Given up on: a late signature never answers this ask or the next one.
      if (asking.signal.aborted) return;
      // This browser reaches a passkey of this pod: remembered, so it is
      // not offered to set one up here.
      rememberThisDevicePasskey();
      settle({
        proof: {
          kind: "passkey",
          challengeId: challenge.challengeId,
          credential,
        },
      });
    } catch (err) {
      if (asking.signal.aborted) return;
      const cancelled = err instanceof PasskeyCancelled;
      const offer = otherRoute(plan, route);
      const { word, name } = failedPromptWord({
        cancelled,
        route,
        offer,
        deviceName: devicePasskeyName(challenge),
        onMac:
          typeof navigator !== "undefined" &&
          /Macintosh/.test(navigator.userAgent),
      });
      setPhase(ask, {
        kind: "ready",
        challenge,
        note: name ? t(word, { name }) : t(word),
        fallback: offer,
        promptFailed: true,
        // A closed prompt too: an extension's "no passkey found" is the
        // evidence that tells it from a person closing the prompt.
        copyDetail:
          err instanceof PasskeyCancelled
            ? err.detail
            : webauthnErrorDetail(err),
      });
    }
  }

  // A change this page makes itself (`doing`), not an approval: its own
  // words, and only this browser can prove it (no Relay).
  const doing = ask?.subject.doing ?? null;
  const decline = () => {
    prompt.current?.abort();
    settle({
      error: new PresenceDeclined(t(doing ? "declined.act" : "declined")),
    });
  };
  const challenge =
    phase.kind === "ready" || phase.kind === "signing" ? phase.challenge : null;
  const progress = ask?.progress;
  const view = presenceDialogView({
    phase:
      phase.kind === "ready" || phase.kind === "signing"
        ? {
            kind: phase.kind,
            passkey: phase.challenge.passkey !== null,
            deviceKeys: phase.challenge.deviceKeys,
            note: phase.kind === "ready" ? phase.note : null,
            fallback: phase.kind === "ready" ? phase.fallback : null,
            copyDetail: phase.kind === "ready" ? phase.copyDetail : null,
            promptFailed: phase.kind === "ready" && phase.promptFailed === true,
          }
        : phase,
    passkeySupported: isPasskeyAssertionSupported(),
    progress,
    // A set of approvals (one Approve all) is signed here: Relay approves
    // one request at a time.
    inBrowserOnly:
      doing !== null || (ask !== null && "approvalSet" in ask.subject),
    addPasskeyOpened: ours && opened.addPasskey,
    typed: challenge ? canType(challenge) : false,
    codeMode,
    setUpAllowed:
      ask !== null && mayOfferSetUp(ask.subject) && isPasskeySupported(),
    setUpOpen: ours && opened.setUp,
  });
  /** This device now holds its passkey: back to Confirm, on a new challenge. */
  const setUpDone = () => {
    toggle("setUp", false);
    if (ask) void read.current(ask, t("setUp.done"));
  };
  const reread = () =>
    ask &&
    void read.current(
      ask,
      null,
      phase.kind === "read-failed" && phase.mayPass === true
    );
  // A request approved elsewhere (Relay) while this dialog is open: the page
  // draws it, and the dialog leaves. A failed read changes nothing here.
  const checkRequest = async (current: Ask) => {
    if (view.relayDevice === null || !("proposalId" in current.subject)) return;
    const { proposalId } = current.subject;
    const fresh = await utils.client.proposals.get
      .query({ proposalId })
      .catch(() => null);
    if (!fresh || live.current !== current) return;
    utils.proposals.get.setData({ proposalId }, fresh);
    if (isProposalUndecided(fresh.status)) return;
    settle({
      error: new PresenceDeclined(
        t(
          fresh.status === "approved"
            ? "elsewhere.approved"
            : "elsewhere.decided"
        )
      ),
    });
  };
  const tryAgain = () => {
    if (ask) void checkRequest(ask);
    reread();
  };
  // Back on this page: what was approved, or added, elsewhere is seen. The
  // dialog keeps what it shows until the answer is there.
  const onReturn = useRef<() => void>(() => undefined);
  onReturn.current = () => {
    if (!ask || phase.kind !== "ready") return;
    void checkRequest(ask);
    if (phase.challenge.passkey || canType(phase.challenge) || view.panel)
      return;
    readChallenge(challengeInput(ask.subject)).then(
      (fresh) =>
        setState((prev) =>
          prev.ask === ask && prev.phase.kind === "ready"
            ? { ...prev, phase: { ...prev.phase, challenge: fresh } }
            : prev
        ),
      () => undefined
    );
  };
  useEffect(() => {
    if (!ask) return;
    const seen = () => {
      if (document.visibilityState === "visible") onReturn.current();
    };
    document.addEventListener("visibilitychange", seen);
    return () => document.removeEventListener("visibilitychange", seen);
  }, [ask]);
  const by = view.codeField ? ".code" : view.relayLead ? ".relay" : "";
  const relayLine =
    view.relayDevice === null
      ? null
      : view.relayDevice
        ? t(view.relayLead ? "relay.lead.device" : "relay.device", {
            device: view.relayDevice,
          })
        : t(view.relayLead ? "relay.lead.any" : "relay.any");
  const status = !view.status
    ? ""
    : "word" in view.status
      ? t(view.status.word)
      : view.status.note;

  return (
    <Modal
      isOpen={ask !== null && (!ask.upFront || shown)}
      onClose={decline}
      isDismissable={phase.kind !== "signing"}
      size="md"
      // At the top on a phone: its keyboard covers the bottom half, the code
      // field with it.
      placement="top-center"
      scrollBehavior="inside"
      data-presence-dialog=""
    >
      <ModalContent>
        <ModalHeader className="flex items-center gap-2 type-body font-semibold">
          <Fingerprint aria-hidden className="h-4 w-4 text-primary" />
          {progress && progress.total > 1
            ? t("title.progress", {
                index: progress.index,
                total: progress.total,
              })
            : t("title")}
        </ModalHeader>
        <ModalBody className="gap-3 type-caption text-foreground/85">
          {view.panel ? (
            <DeviceLinkPanel
              onDone={setUpDone}
              onCancel={() => toggle("setUp", false)}
            />
          ) : (
            <>
              {doing ? (
                <p>{t(view.codeField ? "act.code" : "act", { doing })}</p>
              ) : challenge ? (
                <ApprovingWhat
                  proposalId={challenge.proposalId}
                  label={ask?.subject.label}
                  by={by}
                />
              ) : (
                <p>{t("action.unnamed")}</p>
              )}
              {view.relayLead && (
                <p className="font-medium" data-presence-relay-lead="">
                  {relayLine}
                </p>
              )}
              {view.codeField && challenge && (
                <Input
                  autoFocus
                  size="sm"
                  label={t("code.label")}
                  description={t("code.help")}
                  value={typedCode}
                  onValueChange={setTypedCode}
                  autoComplete="one-time-code"
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck="false"
                  enterKeyHint="done"
                  isDisabled={view.busy}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void submitCode(challenge);
                  }}
                  data-presence-code=""
                />
              )}
              <div className="flex flex-col items-start gap-1">
                <button
                  type="button"
                  aria-expanded={whyOpen}
                  aria-controls="presence-dialog-why"
                  onClick={() => toggle("why", !whyOpen)}
                  className="inline-flex min-h-8 items-center type-meta font-medium text-primary underline-offset-2 hover:underline"
                >
                  {t("whyToggle")}
                </button>
                {whyOpen && (
                  <p id="presence-dialog-why" className="text-foreground/65">
                    {t(doing ? "why.act" : "why")}
                  </p>
                )}
              </div>
              {view.notice && (
                <div className="flex flex-col gap-1 rounded-lg bg-warning/[0.06] px-3 py-2 ring-1 ring-inset ring-warning/25">
                  {view.notice === "noPasskey" && (
                    <p className="font-medium">
                      {t(doing ? "noPasskey.title.act" : "noPasskey.title")}
                    </p>
                  )}
                  <p>
                    {view.notice === "noPasskey"
                      ? t(
                          view.primary === "setUp"
                            ? "noPasskey.body.setUp"
                            : "noPasskey.body"
                        )
                      : t("unsupported.body")}
                  </p>
                </div>
              )}
              {/* ONE status line, always mounted, so a screen reader hears each
              change of what the dialog is doing. */}
              <p role="status" aria-live="polite" className={TONE[view.tone]}>
                {status}
              </p>
              {view.detail && (
                <p className="-mt-2 type-meta text-foreground/45">
                  {view.detail}
                </p>
              )}
              {view.copyDetail && (
                <div className="-mt-2">
                  <CopyButton
                    text={view.copyDetail}
                    label={t("copyDetails")}
                    variant="light"
                    ariaLabel={t("copyDetailsA11y")}
                  />
                </div>
              )}
              {relayLine && !view.relayLead && (
                <p className="text-foreground/55">{relayLine}</p>
              )}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                {view.useCode && (
                  <button
                    type="button"
                    onClick={() => toggle("codeMode", true)}
                    className="inline-flex min-h-8 items-center type-meta font-medium text-primary underline-offset-2 hover:underline"
                  >
                    {t("presence.useCode")}
                  </button>
                )}
                {view.codeField && challenge?.passkey && (
                  <button
                    type="button"
                    onClick={() => toggle("codeMode", false)}
                    className="inline-flex min-h-8 items-center type-meta font-medium text-primary underline-offset-2 hover:underline"
                  >
                    {t("usePasskey")}
                  </button>
                )}
                {phase.kind !== "reading" && (
                  <a
                    href={RECOVERY_PATH}
                    target="_blank"
                    rel="noopener"
                    className="inline-flex min-h-8 items-center type-meta text-foreground/60 underline-offset-2 hover:text-foreground hover:underline"
                    data-presence-lost=""
                  >
                    {t("presence.lost")}
                  </a>
                )}
                {view.setUp && (
                  <button
                    type="button"
                    onClick={() => toggle("setUp", true)}
                    className="inline-flex min-h-8 items-center type-meta font-medium text-primary underline-offset-2 hover:underline"
                    data-presence-set-up=""
                  >
                    {t("setUp")}
                  </button>
                )}
              </div>
            </>
          )}
        </ModalBody>
        <ModalFooter>
          <Button variant="light" onPress={decline}>
            {t(view.decline)}
          </Button>
          {/* With the panel open, its own actions lead; the way out stays. */}
          {view.secondary === "tryAgain" && (
            <Button variant="flat" onPress={tryAgain}>
              {t("tryAgain")}
            </Button>
          )}
          {(view.secondary === "useDevice" ||
            view.secondary === "useManager") && (
            <Button
              variant="flat"
              isDisabled={!challenge || phase.kind !== "ready"}
              onPress={() =>
                challenge &&
                phase.kind === "ready" &&
                phase.fallback &&
                void signWith(challenge, phase.fallback)
              }
            >
              {t(view.secondary)}
            </Button>
          )}
          {view.secondary === "addPasskey" && (
            <Button
              as="a"
              href={PASSKEYS_PATH}
              target="_blank"
              rel="noopener"
              variant="flat"
            >
              {t("addPasskey")}
            </Button>
          )}
          {view.primary === "tryAgain" && (
            <Button color="primary" autoFocus onPress={tryAgain}>
              {t("tryAgain")}
            </Button>
          )}
          {view.primary === "setUp" && (
            <Button
              color="primary"
              autoFocus
              onPress={() => toggle("setUp", true)}
              data-presence-set-up=""
            >
              {t("setUp")}
            </Button>
          )}
          {view.primary === "addPasskey" && (
            <Button
              as="a"
              href={PASSKEYS_PATH}
              target="_blank"
              rel="noopener"
              color="primary"
              autoFocus
              onPress={() => toggle("addPasskey", true)}
            >
              {t("addPasskey")}
            </Button>
          )}
          {view.primary === "confirmCode" && (
            <Button
              color="primary"
              isLoading={view.busy}
              isDisabled={!challenge || !typedCode.trim()}
              onPress={() => challenge && void submitCode(challenge)}
            >
              {t("confirmCode")}
            </Button>
          )}
          {view.primary === "confirm" && (
            <Button
              color="primary"
              autoFocus
              isLoading={view.busy}
              isDisabled={!challenge}
              onPress={() => challenge && void signWith(challenge)}
            >
              {t("confirm")}
            </Button>
          )}
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

const TONE = {
  muted: "text-foreground/55",
  warning: "text-warning-600",
  danger: "text-danger",
} as const;

type ConfirmBy = "" | ".code" | ".relay";

/** "To approve “<heading>”…": the request's heading, as its own page names it. */
function ApprovingWhat({
  proposalId,
  label,
  by,
}: {
  proposalId: string;
  /** The page's heading for a request no proposal names. */
  label?: string;
  /** How they confirm, when not with a passkey: the sentence says it. */
  by: ConfirmBy;
}) {
  const t = presenceT();
  if (label) {
    return <p>{t(`action${by}`, { action: label })}</p>;
  }
  return <ProposalHeading proposalId={proposalId} by={by} />;
}

function ProposalHeading({
  proposalId,
  by,
}: {
  proposalId: string;
  by: ConfirmBy;
}) {
  const t = presenceT();
  const query = trpc.proposals.get.useQuery(
    { proposalId },
    { enabled: isUuid(proposalId), retry: false }
  );
  const p = query.data;
  if (!p) return <p>{t(`action.unnamed${by}`)}</p>;
  const payload =
    (p as { request?: { data?: unknown } | null }).request?.data ?? p.data;
  const { heading } = proposalHeading(p, payload);
  return <p>{t(`action${by}`, { action: heading })}</p>;
}
