"use client";

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@synap-core/api-types";
import {
  AppOpening,
  GIVE_UP_AFTER_MS,
} from "../../_lib/app-opening/app-opening";
import { ReceiverShell } from "../../_lib/receiver-shell";
import { PresetRadio } from "../../_lib/access/access-preset-radio";
import { AGENT_ACCESS_CATALOGS } from "../../_lib/access/agent-access-copy";
import { useT } from "../../../lib/i18n/locale-provider";
import { HostName } from "../../_lib/host-name";
import {
  Accordion,
  AccordionItem,
  Alert,
  Button,
  CardBody,
  CardHeader,
  Chip,
  Spinner,
  Switch,
} from "@heroui/react";
import {
  Ban,
  Check,
  ChevronRight,
  Info,
  Monitor,
  Plug,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sparkles,
  X,
} from "lucide-react";

import Link from "next/link";
import {
  FIRST_PARTY_CLIENT_NAMES,
  buildObjectActionTitle,
  humanizeToken,
} from "@synap-core/types/vocabulary";
import { formatRelative } from "../../../lib/format";
import { trpc } from "../../../lib/trpc";
import { useDecideOAuthAuthorization } from "../../_lib/presence/use-request-doors";
import {
  clientDomain,
  consentWidth,
  invalidRequestHint,
  spaceHintFirst,
} from "./consent-model";
import {
  allowNew,
  canRows,
  cantGive,
  heldPermissionsOf,
  contractDraft,
  contractOf,
  appPickOf,
  firstDraft,
  heldOfContract,
  namesOfNamed,
  offerOfContract,
  wasPairs,
  draftBlockedReason,
  draftHeadline,
  heldAccessOf,
  newAllowed,
  offerOf,
  placeNames,
  reconsentChanges,
  reconsentDraft,
  setPermission,
  type CantGive,
  type ConsentDraft,
  type ReconsentChange,
} from "./consent-access";
import { AccessLines } from "./AccessLines";
import { consentT, scopeWords, setPodKindNames } from "./copy";
import { actsAsNote, refusalWords, signInWords } from "./server-words";
import { AskConsent, askCurrentOf, askHeading, askViewOf } from "./AskConsent";
import {
  allowPayload,
  podApprovedAllow,
  showsErrorScreen,
} from "./allow-payload";
import { hereNow, signInHref } from "../../../lib/sign-in-href";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { personError } from "../../_lib/person-error";
import { readableError } from "../../../lib/format";

export interface ConsentParams {
  clientId: string;
  redirectUri: string;
  responseType?: string;
  scope?: string;
  state?: string;
  codeChallenge?: string;
  codeChallengeMethod?: string;
  /** RFC 8707 — round-tripped so the code is bound to it (re-validated server-side). */
  resource?: string;
  /** OIDC step-up: a fresh sign-in is required first (enforced server-side). */
  maxAge?: string;
  prompt?: string;
  /** /authorize's signed request time (`auth_req`), round-tripped. */
  authRequest?: string;
  /**
   * A pod app's `synap_ask`: it asks for ONE MORE thing (the short consent).
   * Re-resolved server-side; the screen shows only what the server returns.
   */
  synapAsk?: string;
}

/**
 * Sign in again, then come back to this same request. `refresh=1` makes the
 * login page re-authenticate a signed-in person (a step-up), and the server
 * re-checks the new sign-in's time when the person decides.
 */
function signInAgain(): void {
  window.location.href = signInHref(hereNow(), { refresh: true });
}

/** The decision was refused because the sign-in is too old for this request. */
function isLoginRequired(err: unknown): boolean {
  return (
    (err as { data?: { reasonCode?: unknown } } | null)?.data?.reasonCode ===
    "LOGIN_REQUIRED"
  );
}

/** A "Confirm it's you" answered with Synap Cloud only: a pod credential is needed. */
function isPodCredentialRequired(err: unknown): boolean {
  return (
    (err as { data?: { reasonCode?: unknown } } | null)?.data?.reasonCode ===
    "POD_CREDENTIAL_REQUIRED"
  );
}

/** Sign in again with a credential at this pod only, then come back here. */
function signInWithPodCredential(): void {
  window.location.href = signInHref(hereNow(), {
    refresh: true,
    credential: "pod",
  });
}

/** Who to start again from when the request itself is not valid. */
function requesterName(clientId: string): string {
  return FIRST_PARTY_CLIENT_NAMES[clientId] ?? consentT()("invalid.requester");
}

export type Step =
  | { kind: "idle" }
  | { kind: "working"; approve: boolean }
  | { kind: "denied" }
  | { kind: "error"; message: string }
  /** Sent to sign in again (`prompt=login` / `max_age`); nothing to decide. */
  | { kind: "reconfirming" }
  /** A Synap Cloud sign-in cannot confirm this; a pod credential is needed. */
  | { kind: "pod_credential" };

export function ConsentForm({
  params,
  podHost,
  identity,
  spaceHint,
}: {
  params: ConsentParams;
  podHost?: string;
  identity?: string;
  /**
   * The launch's `space_hint`: that space is listed first where the person
   * can give it. Kept OUT of `params`, so it never reaches the server.
   */
  spaceHint?: string;
}) {
  const [step, setStep] = useState<Step>({ kind: "idle" });

  // Resolves the client server-side. Never retried on failure: an unknown
  // client or an unregistered redirect_uri is a permanent condition, and
  // hammering it just repeats the same rejection.
  const context = trpc.apiKeys.getOAuthConsentContext.useQuery(params, {
    retry: false,
    refetchOnWindowFocus: false,
  });

  // With the proof of presence: connecting an app or an AI client is setup
  // (W3). "Sign in with Synap" (an `app` client: no AI, no key) is the one
  // consent the pod does not gate.
  const decide = useDecideOAuthAuthorization({
    needsProof: !!context.data && context.data.clientKind !== "app",
    label: context.data?.clientName
      ? buildObjectActionTitle({
          action: "connect",
          objectKind: "app",
          objectName: context.data.clientName,
        })
      : null,
  });

  // `prompt=login` / `max_age` and the current sign-in is too old: sign in
  // again before anything is shown to decide on.
  const reauthenticate = context.data?.reauthenticate ?? false;
  useEffect(() => {
    if (reauthenticate) signInAgain();
  }, [reauthenticate]);
  const reconfirming = reauthenticate || step.kind === "reconfirming";
  // Re-confirmed with Synap Cloud only: ask for the pod password or passkey.
  const podCredential =
    !reconfirming &&
    (context.data?.podCredentialRequired === true ||
      step.kind === "pod_credential");

  // A pod app (CIMD client): the person gives it a draft of AppAccess v2
  // ("It can", "In", "It changes things in"), bounded by the offer.
  const offered = context.data?.app ?? null;
  const app = useMemo(
    () =>
      offered
        ? {
            ...offered,
            permissions: spaceHintFirst(offered.permissions, spaceHint),
          }
        : null,
    [offered, spaceHint]
  );
  // The W3d contract (`app.access`) when this pod sends it; else today's offer.
  const contract = useMemo(() => contractOf(app), [app]);
  const offer = useMemo(
    () =>
      app
        ? contract
          ? offerOfContract(contract, spaceHint)
          : offerOf(app)
        : null,
    [app, contract, spaceHint]
  );
  const [draft, setDraft] = useState<ConsentDraft | null>(null);
  // What it asks for: the draft the screen starts on, kept so the preset
  // row can say when the person is back on it.
  const [asked, setAsked] = useState<ConsentDraft | null>(null);
  useEffect(() => {
    if (app && offer) {
      // A re-consent starts from what the connection holds, a first consent
      // from the app's declared defaults (`firstDraft`, writes only for an
      // app Synap checked).
      const start = contract
        ? contractDraft(contract, offer, { verified: app.verified })
        : reconsentDraft(heldAccessOf(app.approved), offer, {
            verified: app.verified,
          });
      setDraft(start);
      setAsked(start);
    }
  }, [app, offer, contract]);
  // A re-consent says what changes first; its title and buttons follow.
  const confirming = useMemo(
    () =>
      !!app &&
      !!offer &&
      reconsentChanges(
        contract ? heldOfContract(contract) : heldAccessOf(app.approved),
        offer,
        canRows(offer, app.actsAs.kind),
        contract?.reconsent ? wasPairs(contract.reconsent) : app.approved,
        contract ? heldPermissionsOf(contract) : undefined
      ).length > 0,
    [app, offer, contract]
  );
  // An app Synap has not checked is named by its domain, never by the name
  // it gives itself (its `client_name` is its own words).
  const appName = app
    ? app.verified
      ? (context.data?.clientName ?? app.domain)
      : app.domain
    : "";
  setPodKindNames(app?.kindNames);
  const t = consentT();
  // The short ask: the contract's (v1.1: only when the connection names a
  // project) when the pod sends it, else today's pairs.
  const ask = app?.ask ?? null;
  const askView = app && offer ? askViewOf({ ask, contract, offer }) : null;
  // Q4: the first write place a short ask needs. It starts on the ask's own
  // spaces, else the server's suggestion for an app Synap checked.
  const [askWrite, setAskWrite] = useState<ConsentDraft | null>(null);
  const askWriteDraft =
    askView?.needsWritePlace && offer && app
      ? (askWrite ?? {
          ...firstDraft(offer, { verified: app.verified }),
          write: {
            spaces:
              askView.askedSpaceIds.length > 0
                ? [...askView.askedSpaceIds]
                : app.verified
                  ? [...(contract?.places.write.suggestedSpaceIds ?? [])]
                  : [],
            projects: [],
            // A short ask never reaches the pod place (an added write never joins it).
            podPlace: false,
          },
        })
      : null;
  // What Allow sends, from ONE pure rule (`allowPayload`, tested).
  const payload = allowPayload({
    app,
    contract,
    offer,
    draft,
    askWrite: askWriteDraft,
  });

  // Approved for the whole pod by a pod admin (decision 15a58e96): what the
  // page sends at once, or null when the person decides on the screen.
  const podApprovedInput = podApprovedAllow(
    params,
    context.data?.podConsent,
    reconfirming || podCredential
  );

  // The app was not opened though nothing is asked of the person: say so, with
  // a retry. `decideHere`: the pod took the approval back, the screen decides.
  const [openFailed, setOpenFailed] = useState<{ line?: string } | null>(null);
  const [decideHere, setDecideHere] = useState(false);
  // The pod-approved Allow is out and not answered: never send a second one.
  const approving = useRef(false);
  // Nothing answered for `GIVE_UP_AFTER_MS`.
  const [stalled, setStalled] = useState(false);

  const act = useCallback(
    (approve: boolean, opts?: { podApproved?: boolean }) => {
      setStep({ kind: "working", approve });
      if (opts?.podApproved) approving.current = true;
      decide.mutate(
        opts?.podApproved && podApprovedInput
          ? // The server gives what the approval gives, in the person's own
            // spaces; nothing was ticked here.
            podApprovedInput
          : {
              ...params,
              approve,
              // Typed fields of the decide input (W3d, #1197): today's pairs, the
              // v2 access, or a short ask's first write place (`allowPayload`).
              ...(payload.approved ? { approved: payload.approved } : {}),
              ...(payload.access ? { access: payload.access } : {}),
              ...(payload.askWritePlace
                ? { askWritePlace: payload.askWritePlace }
                : {}),
              // An app sign-in is approved for exactly what this screen showed.
              appSignInFingerprint: context.data?.appSignIn?.fingerprint,
            },
        {
          onSuccess: ({ redirectTo }) => {
            if (opts?.podApproved) approving.current = false;
            // Built server-side from the client's REGISTERED redirect_uri, so
            // this is never an attacker-chosen destination. Top-level navigate
            // (not router.push) — the target is off-origin.
            window.location.href = redirectTo;
          },
          onError: (err) => {
            if (opts?.podApproved) {
              approving.current = false;
              setStalled(false);
            }
            if (isLoginRequired(err)) {
              setStep({ kind: "reconfirming" });
              signInAgain();
              return;
            }
            if (isPodCredentialRequired(err)) {
              setStep({ kind: "pod_credential" });
              return;
            }
            if (opts?.podApproved) {
              // Read the request again. The approval stopped holding (its
              // document changed, an admin ended it): the person decides on
              // the screen, as for any app. It still holds, or the pod does
              // not answer: there is nothing to decide, the app did not open.
              setStep({ kind: "idle" });
              void context.refetch().then((again) => {
                const holds =
                  again.data?.podConsent?.decision === "silent" &&
                  !(again.isError && !isTransient(again.error));
                if (!holds) {
                  setDecideHere(true);
                  return;
                }
                setOpenFailed({
                  line: isTransient(err)
                    ? undefined
                    : refusalWords(
                        err,
                        clientDomain(params.clientId),
                        personError(err)
                      ),
                });
              });
              return;
            }
            if (!approve) {
              // Deny should never strand the user on an error screen; the
              // authorization simply did not happen.
              setStep({ kind: "denied" });
              return;
            }
            setStep({
              kind: "error",
              message:
                refusalWords(
                  err,
                  clientDomain(params.clientId),
                  personError(err)
                ) ?? personError(err),
            });
          },
        }
      );
    },
    [decide, params, payload, context, podApprovedInput]
  );

  // Nothing is decided here for a pod-approved app, so the page allows at
  // once, once, and the person lands back in the app. The server re-derives
  // the approval; `prompt=consent`, an app's ask for one more thing or a
  // changed document show the screen.
  // Never inside a frame: a page that draws this one cannot ride its
  // automatic Allow (`frame-ancestors` already keeps other origins out).
  const podApproved = podApprovedInput !== null && !isFramed();
  const autoAllowed = useRef(false);
  useEffect(() => {
    if (!podApproved || autoAllowed.current) return;
    autoAllowed.current = true;
    act(true, { podApproved: true });
  }, [podApproved, act]);
  const podApprovalLapsed = context.data?.podConsent?.reason === "lapsed";

  const busy = step.kind === "working";
  // "Sign in with Synap": every sentence below comes from the server, derived
  // from the grant the person would receive — never written here.
  const appSignIn = context.data?.appSignIn ?? null;
  const signInSaid = appSignIn ? signInWords(appSignIn) : null;
  // A Synap app (desktop, Relay) signing the person in on this device. Its
  // name comes from the server (the vocabulary door); a loopback redirect is
  // this computer, anything else the app's own link on a phone.
  const firstParty =
    context.data?.clientKind === "first_party"
      ? {
          name: context.data.clientName,
          // An app registered by its metadata document is named by its
          // domain too: its name is its own words, the domain is proven.
          domain: clientDomain(context.data.clientId),
          onComputer: isLoopbackHost(context.data.redirectHost),
          redirectHost: context.data.redirectHost,
          // The app re-confirms a device it holds (a step-up). The server
          // decides, and binds the code to it: it can never make a device.
          reconfirm: context.data.reconfirmDevice,
        }
      : null;

  // Nothing to decide, or not known yet: the quiet screen, one element from
  // the first read to the app itself, so it never changes shape. The app is
  // named there only once the SERVER said it is approved or remembered: until
  // then its name and picture are its own claim.
  const opening = podApproved && !decideHere;
  const unread =
    !context.data &&
    (context.isLoading || context.isFetching || isTransient(context.error));
  const quiet =
    (opening || unread) &&
    !reconfirming &&
    !podCredential &&
    step.kind !== "denied";
  const readFailed = unread && context.isError && !context.isFetching;
  const waiting = quiet && !stalled && !readFailed && !(opening && openFailed);
  // Each wait has its own patience: the read, then the Allow, then a retry.
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setStalled(true), GIVE_UP_AFTER_MS);
    return () => clearTimeout(timer);
  }, [waiting, opening]);

  // Read where things stand first. An Allow still out is left to answer: it is
  // never sent twice.
  const retryOpening = () => {
    setStalled(false);
    setOpenFailed(null);
    void context.refetch().then((again) => {
      if (approving.current) return;
      if (again.isError && isTransient(again.error)) {
        setOpenFailed({});
        return;
      }
      if (again.isError || again.data?.podConsent?.decision !== "silent") {
        setDecideHere(true);
        return;
      }
      act(true, { podApproved: true });
    });
  };

  if (quiet) {
    return (
      <AppOpening
        app={
          opening
            ? {
                id: params.clientId,
                name: context.data?.clientName ?? appName,
                icon: context.data?.podConsent?.icon,
              }
            : null
        }
        failure={
          opening && (openFailed || stalled)
            ? { line: openFailed?.line, onRetry: retryOpening }
            : readFailed || stalled
              ? {
                  onRetry: () => {
                    setStalled(false);
                    void context.refetch();
                  },
                  busy,
                  other: {
                    label: t("readFailed.decline"),
                    onPress: () => act(false),
                  },
                }
              : null
        }
      />
    );
  }

  return (
    <ReceiverShell
      podHost={podHost}
      identity={identity}
      width={consentWidth(params.clientId)}
    >
      <CardHeader className="flex flex-col items-start gap-3 px-7 pt-7 pb-0">
        <span
          aria-hidden
          className="
              flex h-11 w-11 items-center justify-center
              rounded-lg
              bg-primary/10 ring-1 ring-inset ring-primary/20
              text-primary
            "
        >
          <Plug className="h-5 w-5" strokeWidth={2} />
        </span>
        <div className="flex flex-col gap-1">
          <p className="text-xs font-semibold uppercase tracking-[0.06em] text-foreground/65">
            {firstParty
              ? t("firstParty.eyebrow")
              : app && (askView || confirming)
                ? t("eyebrow.access")
                : t("eyebrow.connection")}
          </p>
          {firstParty ? (
            <>
              <h1 className="font-heading text-xl font-medium leading-tight tracking-tight text-foreground">
                {firstParty.reconfirm
                  ? t("firstParty.confirm")
                  : t("firstParty.title", { name: firstParty.name })}
              </h1>
              <p className="text-sm leading-relaxed text-foreground/65">
                {t(
                  firstParty.onComputer
                    ? "firstParty.computer"
                    : "firstParty.phone"
                )}
                {podHost ? t("firstParty.to", { host: podHost }) : ""}
                {identity ? t("firstParty.as", { identity }) : ""}.
              </p>
            </>
          ) : app ? (
            <PodAppHeading
              domain={app.domain}
              verified={app.verified}
              clientName={context.data?.clientName ?? app.domain}
              podHost={podHost}
              identity={identity}
              title={
                askView
                  ? // The contract's title names every place (v1.2), but
                    // only a Synap app's: an unverified app goes by its domain.
                    askHeading({
                      verified: app.verified,
                      serverTitle: contract?.ask?.title,
                      appName,
                      count: askView.lines.length,
                    })
                  : t(confirming ? "title.confirm" : "title.connect", {
                      name: appName,
                    })
              }
            />
          ) : (
            <>
              <h1 className="font-heading text-xl font-medium leading-tight tracking-tight text-foreground">
                {/* Registered by an unauthenticated DCR call — attacker-choosable
                      display text. React escapes it; it is NEVER rendered as markup.
                      An app sign-in's name is its owner's app name on this pod. */}
                {t(appSignIn ? "generic.signIn" : "generic.connect", {
                  name: context.data?.clientName ?? t("generic.anApp"),
                })}
              </h1>
              <p className="text-sm leading-relaxed text-foreground/65">
                {signInSaid ? signInSaid.headline : t("generic.asks")}
              </p>
            </>
          )}
        </div>
      </CardHeader>

      <CardBody className="flex flex-col gap-5 px-7 pb-7 pt-5">
        {reconfirming ? (
          <ReconfirmingNotice />
        ) : podCredential ? (
          <PodCredentialNotice
            name={context.data?.clientName ?? requesterName(params.clientId)}
            onContinue={signInWithPodCredential}
          />
        ) : (
          <>
            {podApprovalLapsed && step.kind !== "denied" ? (
              <PodApprovalLapsedNotice />
            ) : null}
            {context.isError &&
              (isTransient(context.error) ? (
                <OfferUnread
                  retrying={context.isFetching}
                  onRetry={() => void context.refetch()}
                  onDecline={() => act(false)}
                  busy={busy}
                />
              ) : (
                <Problem
                  title={t("invalid.title")}
                  message={refusalWords(
                    context.error,
                    clientDomain(params.clientId),
                    readableError(context.error.message)
                  )}
                  hint={invalidRequestHint(params.clientId)}
                />
              ))}

            {context.data &&
              app &&
              offer &&
              askView &&
              step.kind !== "denied" && (
                <AskConsent
                  appName={appName}
                  view={askView}
                  offer={offer}
                  current={askCurrentOf(app, contract)}
                  names={{
                    ...namesOfNamed(contract?.current),
                    ...placeNames(offer),
                  }}
                  writePlace={
                    askWriteDraft
                      ? { draft: askWriteDraft, onChange: setAskWrite }
                      : null
                  }
                  busy={busy}
                  step={step}
                  onDecide={act}
                />
              )}

            {context.data &&
              app &&
              offer &&
              draft &&
              !askView &&
              step.kind !== "denied" && (
                <AppConsent
                  app={app}
                  appName={appName}
                  registeredAt={context.data.registeredAt}
                  redirectHost={context.data.redirectHost}
                  draft={draft}
                  asked={asked}
                  onDraft={setDraft}
                  onSpaceCreated={() => void context.refetch()}
                  busy={busy}
                  step={step}
                  blockedReason={draftBlockedReason(
                    draft,
                    offer,
                    canRows(offer, app.actsAs.kind)
                  )}
                  onDecide={act}
                  spaceHint={spaceHint}
                />
              )}

            {context.data &&
              firstParty &&
              step.kind !== "denied" &&
              step.kind !== "error" && (
                <FirstPartyConsent
                  {...firstParty}
                  busy={busy}
                  step={step}
                  onDecide={act}
                />
              )}

            {context.data &&
              !app &&
              !firstParty &&
              step.kind !== "denied" &&
              step.kind !== "error" && (
                <>
                  <div className="flex flex-col gap-2.5 rounded-lg bg-foreground/[0.03] px-4 py-3 ring-1 ring-inset ring-foreground/10">
                    <Row
                      label={t("row.application")}
                      value={context.data.clientName}
                    />
                    {/* Any client can register itself a minute before asking — a
                    fresh registration for a familiar name is worth a pause. */}
                    <Row
                      label={t("row.registered")}
                      value={formatRelative(context.data.registeredAt, {
                        style: "long",
                      })}
                    />
                    {/* An app sign-in names WHO registered the app on this pod —
                    the person decides whether to trust it as that member. */}
                    {appSignIn ? (
                      <Row
                        label={t("row.registeredBy")}
                        value={signInSaid?.registeredBy ?? ""}
                      />
                    ) : null}
                    {/* The host the authorization code is actually delivered to —
                    the single most useful signal for spotting a bad request,
                    and the one field a user must read IN FULL. NOT rendered
                    through `Row`: `Row` truncates the end, so `claude.ai.evil.com`
                    would read as `claude.ai.evi…`, hiding the real registrable
                    domain — the exact string phishing relies on. Full-width,
                    wrapping, at elevated weight: the redirect host, not the
                    attacker-choosable Application name, is this screen's trust
                    anchor. */}
                    <div className="flex flex-col gap-1 pt-0.5">
                      <span className="text-sm text-foreground/65">
                        {t("facts.sendsBack")}
                      </span>
                      <HostName
                        host={context.data.redirectHost}
                        className="text-sm text-foreground/90"
                      />
                    </div>
                    {appSignIn ? (
                      <div className="flex flex-col gap-2 pt-1.5">
                        <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-[0.04em] text-foreground/65">
                          <ShieldCheck className="h-3 w-3" aria-hidden />{" "}
                          {t("row.actsAsYou")}
                        </p>
                        <ul className="flex flex-col gap-2">
                          {signInSaid?.spaces.map((space) => (
                            <li
                              key={space.workspaceId}
                              className="flex items-start gap-2"
                            >
                              <Check
                                className="mt-[3px] h-3 w-3 shrink-0 text-primary"
                                aria-hidden
                                strokeWidth={2.4}
                              />
                              <span className="text-xs leading-relaxed text-foreground/75">
                                <span className="font-medium text-foreground/90">
                                  {space.name}
                                </span>
                                : {space.can}
                              </span>
                            </li>
                          ))}
                        </ul>
                        <p className="text-xs leading-relaxed text-foreground/75">
                          {signInSaid?.cannot}
                        </p>
                        <p className="text-xs leading-relaxed text-foreground/65">
                          {signInSaid?.note}
                        </p>
                      </div>
                    ) : (
                      <div className="pt-1.5">
                        <p className="mb-2 flex items-center gap-1.5 text-xs font-medium uppercase tracking-[0.04em] text-foreground/65">
                          <ShieldCheck className="h-3 w-3" aria-hidden />{" "}
                          {t("row.willBeAbleTo")}
                        </p>
                        <ul className="flex flex-col gap-2">
                          {context.data.scopes.map((s) => (
                            <li key={s} className="flex items-start gap-2">
                              <Check
                                className="mt-[3px] h-3 w-3 shrink-0 text-primary"
                                aria-hidden
                                strokeWidth={2.4}
                              />
                              <span className="text-xs leading-relaxed text-foreground/75">
                                {scopeWords(s)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>

                  <div className="flex gap-2.5">
                    <Button
                      color="primary"
                      radius="md"
                      size="md"
                      className="flex-1 font-medium"
                      isDisabled={busy}
                      isLoading={busy && step.approve}
                      onPress={() => act(true)}
                    >
                      {t("act.allow")}
                    </Button>
                    <Button
                      variant="flat"
                      radius="md"
                      size="md"
                      className="flex-1"
                      isDisabled={busy}
                      isLoading={busy && !step.approve}
                      onPress={() => act(false)}
                    >
                      {t("act.decline")}
                    </Button>
                  </div>

                  <p className="text-center text-xs leading-relaxed text-foreground/65">
                    {t("revoke.generic")}{" "}
                    <a
                      href="/my-connections"
                      className="text-foreground/65 underline underline-offset-2"
                    >
                      {t("revoke.link")}
                    </a>
                    .
                  </p>
                </>
              )}

            {step.kind === "denied" && (
              <div className="flex flex-col items-center gap-3 py-6 text-center">
                <span
                  aria-hidden
                  className="flex h-12 w-12 items-center justify-center rounded-full bg-foreground/[0.06] text-foreground/65 ring-1 ring-inset ring-foreground/15"
                >
                  <X className="h-6 w-6" strokeWidth={2.2} />
                </span>
                <div className="flex flex-col gap-1">
                  <p className="text-sm font-medium text-foreground">
                    {t("denied.title")}
                  </p>
                  <p className="max-w-[18rem] text-xs text-foreground/65">
                    {askView || (app && app.approved.length > 0)
                      ? t("denied.kept")
                      : t("denied.none")}
                  </p>
                </div>
              </div>
            )}

            {step.kind === "error" && showsErrorScreen(step, app) && (
              <div className="flex flex-col gap-4">
                <Problem title={t("failed.title")} message={step.message} />
                <Button
                  color="primary"
                  radius="md"
                  size="md"
                  className="font-medium"
                  onPress={() => setStep({ kind: "idle" })}
                >
                  {t("act.tryAgain")}
                </Button>
              </div>
            )}
          </>
        )}
      </CardBody>
    </ReceiverShell>
  );
}

/** `127.0.0.1:<port>` or `[::1]:<port>`: the app is listening on this computer. */
function isLoopbackHost(host: string): boolean {
  return host.startsWith("127.0.0.1:") || host.startsWith("[::1]:");
}

/**
 * Shown instead of the decision while the person is sent to sign in again
 * (`prompt=login` / `max_age`): nothing on this screen can be decided yet.
 */
export function ReconfirmingNotice() {
  const t = consentT();
  return (
    <div
      role="status"
      className="flex items-center gap-3 rounded-lg bg-foreground/[0.03] px-4 py-3 ring-1 ring-inset ring-foreground/10"
    >
      <Spinner size="sm" />
      <div className="flex flex-col gap-0.5">
        <span className="text-sm font-medium text-foreground">
          {t("reconfirm.title")}
        </span>
        <span className="text-xs text-foreground/65">
          {t("reconfirm.body")}
        </span>
      </div>
    </div>
  );
}

/** Is this page drawn inside another page? (Unknown counts as framed.) */
function isFramed(): boolean {
  try {
    return typeof window !== "undefined" && window.self !== window.top;
  } catch {
    return true;
  }
}

/**
 * The pod admin approved this app, but its description changed since: the
 * approval waits for the admin to look again, and the person decides here.
 */
export function PodApprovalLapsedNotice() {
  return (
    <Alert
      color="warning"
      variant="flat"
      icon={<Info className="h-4 w-4" aria-hidden />}
      description={consentT()("podApproved.lapsed")}
    />
  );
}

/**
 * A Synap app's "Confirm it's you" answered with Synap Cloud only. Cloud may
 * sign a person in without asking anything, so the pod asks for its own
 * password or passkey; a Cloud-only person makes the change here instead.
 */
export function PodCredentialNotice({
  name,
  onContinue,
}: {
  name: string;
  onContinue: () => void;
}) {
  const t = consentT();
  return (
    <div className="flex flex-col gap-3">
      <div
        role="status"
        className="flex flex-col gap-1 rounded-lg bg-foreground/[0.03] px-4 py-3 ring-1 ring-inset ring-foreground/10"
      >
        <span className="text-sm font-medium text-foreground">
          {t("podCred.title")}
        </span>
        <span className="text-xs leading-relaxed text-foreground/65">
          {t("podCred.why", { name })}
        </span>
        <span className="text-xs leading-relaxed text-foreground/65">
          {t("podCred.cloudOnly")}
        </span>
      </div>
      <Button color="primary" className="self-start" onPress={onContinue}>
        {t("podCred.button")}
      </Button>
    </div>
  );
}

/**
 * A Synap app signing the person in on this device. Always
 * a click, never silent: a loopback redirect cannot prove which program is
 * listening (RFC 8252 §8.6), so the person confirms the app they just opened.
 */
export function FirstPartyConsent({
  name,
  domain,
  onComputer,
  redirectHost,
  reconfirm,
  busy,
  step,
  onDecide,
}: {
  name: string;
  /** The client_id's host for an app registered by its document, else null. */
  domain?: string | null;
  onComputer: boolean;
  redirectHost: string;
  reconfirm: boolean;
  busy: boolean;
  step: Step;
  onDecide: (approve: boolean) => void;
}) {
  const Glyph = onComputer ? Monitor : Smartphone;
  const t = consentT();
  return (
    <>
      <div className="flex flex-col gap-2.5 rounded-lg bg-foreground/[0.03] px-4 py-3 ring-1 ring-inset ring-foreground/10">
        <p className="flex items-center gap-1.5 text-sm font-medium text-foreground/85">
          <Glyph className="h-3.5 w-3.5" aria-hidden />
          {t(reconfirm ? "firstParty.signedIn" : "firstParty.willAct", {
            name,
          })}
        </p>
        <p className="text-xs leading-relaxed text-foreground/75">
          {t(reconfirm ? "firstParty.noteConfirm" : "firstParty.noteSignIn", {
            name,
          })}
        </p>
        {domain ? (
          <div className="flex flex-col gap-1 pt-0.5">
            <span className="text-sm text-foreground/65">
              {t("firstParty.publishedBy")}
            </span>
            <HostName host={domain} className="text-sm text-foreground/90" />
          </div>
        ) : null}
        <div className="flex flex-col gap-1 pt-0.5">
          <span className="text-sm text-foreground/65">
            {t("facts.sendsBack")}
          </span>
          {onComputer ? (
            <span className="text-sm text-foreground/90">
              {t("firstParty.thisComputer")}
            </span>
          ) : (
            <HostName
              host={redirectHost}
              className="text-sm text-foreground/90"
            />
          )}
        </div>
      </div>

      <div className="flex gap-2.5">
        <Button
          color="primary"
          radius="md"
          size="md"
          className="flex-1 font-medium"
          isDisabled={busy}
          isLoading={busy && step.kind === "working" && step.approve}
          onPress={() => onDecide(true)}
        >
          {reconfirm ? t("act.confirm") : t("firstParty.signIn")}
        </Button>
        <Button
          variant="flat"
          radius="md"
          size="md"
          className="flex-1"
          isDisabled={busy}
          isLoading={busy && step.kind === "working" && !step.approve}
          onPress={() => onDecide(false)}
        >
          {t("sheet.cancel")}
        </Button>
      </div>
      <p className="text-center text-xs leading-relaxed text-foreground/65">
        {t("firstParty.signOutBefore")}{" "}
        <Link href="/my-connections" className="underline underline-offset-2">
          {t("firstParty.signOutLink")}
        </Link>
        .
      </p>
    </>
  );
}

/** A pod app's consent section, as `getOAuthConsentContext` returns it. */
export type ConsentApp = NonNullable<
  inferRouterOutputs<AppRouter>["apiKeys"]["getOAuthConsentContext"]["app"]
>;

/** The consent's own copy of the app's offer and rows, derived once per app. */
export function useConsentModel(app: ConsentApp, spaceHint?: string) {
  // The W3d contract when this pod sends it (`app.access`), else today's
  // per-permission offer: one model either way.
  const contract = useMemo(() => contractOf(app), [app]);
  const offer = useMemo(
    () => (contract ? offerOfContract(contract, spaceHint) : offerOf(app)),
    [app, contract, spaceHint]
  );
  const rows = useMemo(
    () => canRows(offer, app.actsAs.kind),
    [offer, app.actsAs.kind]
  );
  const held = useMemo(
    () => (contract ? heldOfContract(contract) : heldAccessOf(app.approved)),
    [app.approved, contract]
  );
  const changes = useMemo(
    () =>
      reconsentChanges(
        held,
        offer,
        rows,
        contract?.reconsent ? wasPairs(contract.reconsent) : app.approved,
        // What the connection already holds is never a "new" ask (C4).
        contract ? heldPermissionsOf(contract) : undefined
      ),
    [held, offer, rows, app.approved, contract]
  );
  const names = useMemo(
    () => ({
      ...namesOfNamed(contract?.current),
      ...namesOfNamed(contract?.reconsent?.proposed),
      ...placeNames(offer),
    }),
    [contract, offer]
  );
  return { contract, offer, rows, held, changes, names };
}

/**
 * The one preset row on an app's first consent (founder, 19 Dec 2026: the
 * same chooser shell on every screen that sets an AI's access): "What it
 * asks for", pre-selected, bounded by the offer. An app is never offered
 * "Read & suggest" (lead default, 20 Dec 2026: an app cannot suggest, it
 * holds no posture). The three lines below are its Customise: a change
 * there leaves the preset off, and picking it again puts the draft back.
 */
export function AppPresetRow({
  asked,
  draft,
  onDraft,
  isDisabled,
}: {
  asked: ConsentDraft;
  draft: ConsentDraft;
  onDraft: (next: ConsentDraft) => void;
  isDisabled?: boolean;
}) {
  const t = useT(AGENT_ACCESS_CATALOGS);
  return (
    <PresetRadio
      label={t("chooser.howMuch")}
      value={appPickOf(draft, asked)}
      isDisabled={isDisabled}
      customNote={t("chooser.custom")}
      testId="consent-presets"
      options={[
        {
          id: "asks",
          name: t("preset.asks.name"),
          line: t("preset.asks.line"),
          recommended: t("chooser.recommended"),
        },
      ]}
      onChange={() => onDraft(asked)}
    />
  );
}

/**
 * A pod app's consent (design A, ui-design 814c0b8d): the live headline,
 * then three lines, "It can", "In" and "It changes things in", each with one
 * door. A re-consent first says what changes, each with a door that narrows
 * it; what it asks that cannot be given is folded below. Every choice edits
 * ONE draft (AppAccess v2's shape, `consent-access`), bounded by the offer:
 * the screen can narrow and never widen.
 */
export function AppConsent({
  app,
  appName,
  registeredAt,
  redirectHost,
  draft,
  asked,
  onDraft,
  onSpaceCreated,
  busy,
  step,
  blockedReason,
  onDecide,
  defaultOpen,
  spaceHint,
}: {
  app: ConsentApp;
  /**
   * What it asks for (the draft the screen started on): with it, a first
   * consent leads with the one preset row ("What it asks for", pre-selected;
   * `AppPresetRow`). The three lines
   * below are its Customise.
   */
  asked?: ConsentDraft | null;
  /** The launch's space, listed first (order only, never sent). */
  spaceHint?: string;
  /** What the app calls itself: the domain for an app Synap has not checked. */
  appName: string;
  registeredAt: Date | string;
  redirectHost: string;
  draft: ConsentDraft;
  onDraft: (next: ConsentDraft) => void;
  onSpaceCreated: () => void;
  busy: boolean;
  step: Step;
  /** Why Allow cannot be pressed (`draftBlockedReason`), or null. */
  blockedReason: string | null;
  onDecide: (approve: boolean) => void;
  /** Which line's sheet starts open (a test, a screenshot). */
  defaultOpen?: "can" | "in" | "write" | null;
}) {
  const t = consentT();
  const { offer, rows, held, changes, names } = useConsentModel(app, spaceHint);
  const groupId = useId();
  const confirming = changes.length > 0;
  const moved = changes.filter((c) => c.mark !== "new");
  // "It can" changed only when the person changed it here: a narrowing door
  // pressed, or the new asks switched on (P4). "In" changes with the new form.
  const canChanged =
    moved.some(
      (c) => c.mark === "wider" && !draft.permissions.has(c.permission)
    ) ||
    changes.some(
      (c) => c.mark === "new" && draft.permissions.has(c.permission)
    );
  const cannot = cantGive(offer, app.ignoredScopes);
  const headline = draftHeadline(draft, offer, rows, names);
  const failed = step.kind === "error" ? step.message : null;
  return (
    <>
      {confirming ? (
        <ReconsentCallout
          appName={appName}
          changes={changes}
          draft={draft}
          busy={busy}
          onDraft={onDraft}
        />
      ) : null}
      {asked && held.kind === "none" && !confirming ? (
        <AppPresetRow
          asked={asked}
          draft={draft}
          onDraft={onDraft}
          isDisabled={busy}
        />
      ) : null}
      {/* The ONE access sentence over the draft: the grant the token will
          carry, as the app's page will say it. */}
      <p
        aria-live="polite"
        className="text-pretty text-sm leading-relaxed text-foreground/90"
      >
        {headline}
      </p>
      <AccessLines
        mode="consent"
        appName={appName}
        declaredPlaces={offer.templates.length > 0}
        draft={draft}
        offer={offer}
        rows={rows}
        actsAs={app.actsAs.kind}
        podWideKinds={app.podWideKinds}
        names={names}
        live={headline}
        onChange={onDraft}
        isDisabled={busy}
        defaultOpen={defaultOpen}
        marks={{
          can: canChanged ? { text: t("mark.changed"), tone: "primary" } : null,
          in:
            held.kind === "reconsent" && moved.length > 0
              ? { text: t("mark.changed"), tone: "primary" }
              : null,
        }}
      />
      {cannot.length > 0 ? (
        <CantGiveFold
          items={cannot}
          create={
            // Only what no space can hold is fixed by creating one (U5).
            cannot.some((c) => c.why === "noSpace") ? (
              <CreateSpace
                templates={app.templates}
                domain={app.domain}
                onCreated={onSpaceCreated}
              />
            ) : null
          }
        />
      ) : null}
      <div className="flex flex-col gap-1">
        {/* Who its token acts as, in the server's words (`actsAs`). */}
        <p className="text-xs leading-relaxed text-foreground/65">
          {actsAsNote(app.actsAs, appName)}
        </p>
        <div className="flex flex-wrap items-baseline gap-x-1.5 text-xs text-foreground/65">
          <span>{t("facts.sendsBack")}</span>
          <HostName
            host={redirectHost}
            className="text-xs text-foreground/90"
          />
          <span aria-hidden>·</span>
          <span>
            {t("facts.firstSeen")}{" "}
            {formatRelative(registeredAt, { style: "long" })}
          </span>
        </div>
      </div>

      {failed !== null ? (
        <Alert
          color="danger"
          role="alert"
          title={t("allowFailed.title", { name: appName })}
          description={
            <span className="flex flex-col gap-0.5">
              <span>{t("allowFailed.hint")}</span>
              {failed ? (
                <span className="break-words text-xs">{failed}</span>
              ) : null}
            </span>
          }
        />
      ) : null}

      <div className="sticky bottom-0 -mx-7 flex flex-col gap-2 bg-content1 px-7 pb-1 pt-2 md:static md:mx-0 md:bg-transparent md:px-0 md:pt-0">
        <div className="flex gap-2.5">
          <Button
            color="primary"
            radius="md"
            size="md"
            className="flex-1 font-medium"
            isDisabled={busy || blockedReason !== null}
            isLoading={busy && step.kind === "working" && step.approve}
            aria-describedby={blockedReason ? `${groupId}-blocked` : undefined}
            onPress={() => onDecide(true)}
          >
            {failed !== null
              ? t("act.tryAgain")
              : confirming
                ? t("act.confirm")
                : t("act.allow")}
          </Button>
          <Button
            variant="flat"
            radius="md"
            size="md"
            className="flex-1"
            isDisabled={busy}
            isLoading={busy && step.kind === "working" && !step.approve}
            onPress={() => onDecide(false)}
          >
            {confirming ? t("act.notNow") : t("act.decline")}
          </Button>
        </div>
        {blockedReason ? (
          <p
            id={`${groupId}-blocked`}
            className="text-center text-xs text-foreground/75"
          >
            {blockedReason}
          </p>
        ) : null}
      </div>
      <p className="text-pretty text-center text-xs leading-relaxed text-foreground/65">
        {t("revoke.before")}{" "}
        <a
          href="/my-connections"
          className="text-foreground/75 underline underline-offset-2"
        >
          {t("revoke.link")}
        </a>
        {t("revoke.after")}
      </p>
    </>
  );
}

export function ReconsentCallout({
  appName,
  changes,
  draft,
  busy,
  onDraft,
}: {
  appName: string;
  changes: readonly ReconsentChange[];
  draft: ConsentDraft;
  busy: boolean;
  onDraft: (next: ConsentDraft) => void;
}) {
  const t = consentT();
  const id = useId();
  const moved = changes.filter((c) => c.mark !== "new");
  const wider = moved.filter((c) => c.mark === "wider");
  const fresh = changes.filter((c) => c.mark === "new");
  const ink = "text-foreground/80";
  return (
    <section
      aria-labelledby={`${id}-t`}
      data-reconsent
      className="flex gap-2.5 rounded-lg bg-default-100 px-3.5 py-3 ring-1 ring-inset ring-foreground/10"
    >
      <Info className={`mt-0.5 h-4 w-4 shrink-0 ${ink}`} aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        {moved.length > 0 ? (
          <>
            {/* The count is what is drawn below (U3). */}
            <p id={`${id}-t`} className="text-sm font-medium text-foreground">
              {t("reconsent.title", { n: moved.length })}
            </p>
            {wider.length > 0 ? (
              <p className={`text-pretty text-xs leading-relaxed ${ink}`}>
                {t("reconsent.body", { name: appName, n: wider.length })}
              </p>
            ) : null}
            <ul className="flex flex-col gap-2">
              {moved.map((c) => {
                const off =
                  c.mark === "wider" && !draft.permissions.has(c.permission);
                return (
                  <li key={c.key} className="flex items-start gap-2">
                    <span
                      aria-hidden
                      className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-content1 text-xs font-medium text-foreground/80 ring-1 ring-inset ring-foreground/15"
                    >
                      {c.mark === "wider" && !off ? "+" : "−"}
                    </span>
                    <span className="flex min-w-0 flex-col">
                      <span className="sr-only">
                        {c.mark === "wider"
                          ? t("reconsent.wider")
                          : t("reconsent.narrower")}
                        :{" "}
                      </span>
                      <span
                        className={`text-sm ${off ? `${ink} line-through` : "text-foreground/90"}`}
                      >
                        <strong className="font-medium">{c.what}</strong>
                        {": "}
                        {c.mark === "wider"
                          ? t("reconsent.nowWas", {
                              now: c.now,
                              was: c.was ?? t("reconsent.nowhere"),
                            })
                          : c.now}
                      </span>
                      {off ? (
                        <span className={`text-xs ${ink}`}>
                          {t("reconsent.turnedOff")}
                        </span>
                      ) : null}
                      {c.mark === "wider" ? (
                        <Button
                          size="sm"
                          variant="light"
                          className="-ml-2 min-h-10 self-start px-2 text-foreground/85 underline underline-offset-2"
                          isDisabled={busy}
                          onPress={() =>
                            onDraft(setPermission(draft, c.permission, off))
                          }
                        >
                          {off ? t("reconsent.undo") : c.narrow}
                        </Button>
                      ) : null}
                    </span>
                  </li>
                );
              })}
            </ul>
          </>
        ) : null}
        {fresh.length > 0 ? (
          <div className="flex flex-col gap-2" data-new-asks>
            {/* Its own heading, with its own count (U3). */}
            <p
              id={moved.length > 0 ? undefined : `${id}-t`}
              className={`flex items-center gap-1.5 text-xs font-medium uppercase tracking-[0.04em] ${ink}`}
            >
              <Sparkles className="h-3 w-3 text-primary" aria-hidden />
              {t("reconsent.new", { n: fresh.length })}
            </p>
            <ul className="flex flex-col gap-2">
              {fresh.map((c) => (
                <li key={c.key} className="flex flex-col gap-0.5">
                  <span className="text-sm text-foreground/90">{c.what}</span>
                  {c.reason ? (
                    <span
                      className={`text-pretty text-xs leading-relaxed ${ink}`}
                    >
                      {/* The developer's words, as text: why it asks. */}
                      <span>{t("reason.prefix")} </span>
                      {c.reason}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
            <Switch
              size="sm"
              classNames={{ base: "min-h-10" }}
              isSelected={newAllowed(draft, changes)}
              isDisabled={busy}
              onValueChange={(on) => onDraft(allowNew(draft, changes, on))}
            >
              <span className="text-sm text-foreground/90">
                {t("reconsent.allowNew")}
              </span>
            </Switch>
          </div>
        ) : null}
        {moved.length > 0 ? (
          <p className={`text-xs ${ink}`}>{t("reconsent.rest")}</p>
        ) : null}
      </div>
    </section>
  );
}

/**
 * What it asked for that cannot be given (design A "Can't grant"): folded,
 * each with its reason and a "Not given" mark. Never a disabled toggle. When
 * some of it is missing only a space, the create-a-space offer sits here,
 * next to those items (U5).
 */
function CantGiveFold({
  items,
  create,
}: {
  items: readonly CantGive[];
  create: ReactNode;
}) {
  const t = consentT();
  return (
    <Accordion
      variant="bordered"
      className="px-3"
      // The fold arrow points right and turns down, as every row's (P10).
      disableIndicatorAnimation
      itemClasses={{
        title: "text-sm text-foreground/85",
        trigger: "min-h-10 py-2",
        content: "pt-0 pb-3",
      }}
    >
      <AccordionItem
        key="cant"
        indicator={({ isOpen }) => (
          <ChevronRight
            aria-hidden
            className={`h-4 w-4 text-foreground/65 ${isOpen ? "rotate-90" : ""}`}
          />
        )}
        aria-label={t("cant.title", { n: items.length })}
        title={t("cant.title", { n: items.length })}
      >
        <ul className="flex flex-col divide-y divide-foreground/10">
          {items.map((i) => (
            <li
              key={i.permission}
              className="flex items-center justify-between gap-3 py-2"
            >
              <span className="flex min-w-0 flex-col">
                <span className="text-sm text-foreground/85">{i.label}</span>
                <span className="text-xs text-foreground/65">{i.reason}</span>
              </span>
              <Chip
                size="sm"
                variant="flat"
                startContent={<Ban className="h-3 w-3" aria-hidden />}
              >
                {t("cant.notGiven")}
              </Chip>
            </li>
          ))}
        </ul>
        {create}
        <p className="pt-1 text-xs text-foreground/65">{t("cant.rest")}</p>
      </AccordionItem>
    </Accordion>
  );
}

function CreateSpace({
  templates,
  domain,
  onCreated,
}: {
  templates: string[];
  domain: string;
  onCreated: () => void;
}) {
  const t = consentT();
  const ensure = trpc.workspaces.ensureTemplate.useMutation();
  const [note, setNote] = useState<string | null>(null);
  const create = (slug: string) => {
    setNote(null);
    ensure.mutate(
      { slug, install: true, reason: `For the app ${domain}` },
      {
        onSuccess: (r) => {
          if (
            r.status === "installed" ||
            r.status === "installing" ||
            r.status === "exists"
          ) {
            onCreated();
          } else if (r.status === "proposed") {
            setNote(t("create.proposed"));
          } else {
            setNote(t("create.refused"));
          }
        },
        onError: (err) => setNote(personError(err, t("create.refused"))),
      }
    );
  };
  if (templates.length === 0) {
    // A state, not an error (rv-ui U9): the screen's neutral hint tone.
    return (
      <p
        role="status"
        className="py-1 text-xs leading-relaxed text-foreground/75"
      >
        {t("create.none")}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2 py-2">
      <p className="text-xs text-foreground/80">{t("create.offer")}</p>
      <div className="flex flex-wrap gap-2">
        {templates.map((slug) => (
          <Button
            key={slug}
            size="sm"
            variant="flat"
            className="min-h-10"
            isLoading={ensure.isPending && ensure.variables?.slug === slug}
            isDisabled={ensure.isPending}
            onPress={() => create(slug)}
          >
            {t("create.from", { name: humanizeToken(slug) })}
          </Button>
        ))}
      </div>
      {note && <p className="text-xs text-foreground/75">{note}</p>}
    </div>
  );
}

export function PodAppHeading({
  domain,
  verified,
  clientName,
  podHost,
  identity,
  title,
}: {
  domain: string;
  verified: boolean;
  clientName: string;
  podHost?: string;
  identity?: string;
  title: string;
}) {
  const t = consentT();
  return (
    <>
      <span className="flex flex-wrap items-center gap-2">
        <Chip
          size="sm"
          variant="flat"
          color={verified ? "primary" : "warning"}
          startContent={
            verified ? (
              <ShieldCheck className="h-3 w-3" aria-hidden />
            ) : (
              <ShieldAlert className="h-3 w-3" aria-hidden />
            )
          }
        >
          {verified ? t("tier.verified") : t("tier.unverified")}
        </Chip>
        <HostName host={domain} className="text-sm text-foreground/75" />
      </span>
      <h1 className="font-heading text-xl font-medium leading-tight tracking-tight text-foreground">
        {title}
      </h1>
      <p className="text-sm leading-relaxed text-foreground/65">
        {/* Self-chosen display text, rendered as text only. */}
        {verified ? null : <>{t("who.callsItself", { name: clientName })} </>}
        {podHost && identity
          ? t("who.podAs", { host: podHost, identity })
          : podHost
            ? t("who.pod", { host: podHost })
            : t("who.yourPod")}
      </p>
    </>
  );
}

/** A read that may answer if asked again: a network failure or a 5xx. */
function isTransient(err: unknown): boolean {
  const status = (err as { data?: { httpStatus?: unknown } } | null)?.data
    ?.httpStatus;
  return typeof status !== "number" || status >= 500;
}

/**
 * The offer could not be read for a reason that may pass (the pod did not
 * answer): a failed state with the retry inside it, saying nothing was
 * given. A request that is not valid is `Problem` instead: retrying it only
 * repeats the same refusal.
 */
export function OfferUnread({
  onRetry,
  retrying,
  onDecline,
  busy,
}: {
  onRetry: () => void;
  retrying: boolean;
  onDecline: () => void;
  busy: boolean;
}) {
  const t = consentT();
  return (
    <div className="flex flex-col items-stretch gap-3">
      <ResourceRowError
        message={t("readFailed.title")}
        hint={
          <p className="type-meta text-foreground/65">{t("readFailed.hint")}</p>
        }
        retrying={retrying}
        onRetry={onRetry}
      />
      <Button
        size="sm"
        variant="light"
        className="min-h-10 self-center"
        isDisabled={busy}
        onPress={onDecline}
      >
        {t("readFailed.decline")}
      </Button>
    </div>
  );
}

function Problem({
  title,
  message,
  hint,
}: {
  title: string;
  message?: string;
  /** A recovery step. A permanent error with no way forward strands the user. */
  hint?: string;
}) {
  return (
    <ResourceRowError
      message={title}
      hint={
        <div className="break-words text-xs text-foreground/75">
          {message && <p className="mt-0.5">{message}</p>}
          {hint && <p className="mt-1.5 text-pretty">{hint}</p>}
        </div>
      }
    />
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 text-sm">
      <span className="shrink-0 text-foreground/65">{label}</span>
      <span className="min-w-0 truncate text-foreground/85">{value}</span>
    </div>
  );
}
