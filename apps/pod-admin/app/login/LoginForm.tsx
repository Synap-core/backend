"use client";

/**
 * Native pod-admin login form.
 *
 * Replaces the redirect to legacy admin-ui's `/admin/kratos` SPA. That flow
 * had a known reload loop on `session_already_available` because its
 * `defaultOnSuccess` reloaded the same URL with `?return=` intact, which
 * re-triggered the form on mount and re-created a flow against an existing
 * session.
 *
 * Behavior here:
 *   • On mount: create a fresh login flow (or fetch one by `?flow=`).
 *     If Kratos says "session already exists", route straight to `returnTo`.
 *   • On submit: post the flow. Success → navigate to `returnTo`. Validation
 *     → re-render with messages. Structural error (CSRF / expired) →
 *     transparently recreate the flow. `session_already_available` →
 *     navigate to `returnTo` (do NOT reload the login page).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { TFunction } from "@synap-core/types/i18n";
import { Button, Input } from "@heroui/react";
import { ShieldCheck, KeyRound, Lock, RefreshCw, UserPlus } from "lucide-react";
import {
  collectErrorMessages,
  cookieScopeCopy,
  createLoginFlow,
  existingSessionAction,
  extractInitialValues,
  fetchSelfServiceFlow,
  FLOW_RESET_ERROR_IDS,
  loginFlowReturnTo,
  mergeHiddenValues,
  pageForFlow,
  pauseSeconds,
  submitLoginFlow,
  type KratosFlow,
  type WhoamiFailure,
  unconfirmedSessionCopy,
} from "../../lib/kratos-flow";
import {
  classifySignInFlow,
  isStateMessage,
  type SelfServiceFlowKind,
  type SignInState,
} from "../../lib/sign-in-state";
import {
  signInAgainReason,
  withLoginHint,
  withoutFederatedSignIn,
} from "../../lib/login-hint";
import { flowDestination, signInHref } from "../../lib/sign-in-href";
import {
  claimCloudAutoStart,
  cloudSignInBody,
} from "../../lib/cloud-auto-start";
import { useT } from "../../lib/i18n/locale-provider";
import { en, fr } from "./copy";
import { SignInCard } from "./sign-in-card";
import { ResourceRowError } from "../(admin)/components/resource-row";
import { personError } from "../_lib/person-error";
import { NoWayHereYet } from "./no-way-here-yet";

interface LoginFormProps {
  returnTo: string;
  initialFlowId: string | null;
  /**
   * The address carries a flow id but no `return` (Kratos' own redirect):
   * the flow's `return_to` and `refresh` say where this sign-in leads.
   */
  destinationFromFlow?: boolean;
  /** Re-authenticate an existing session (Kratos `refresh=true`). */
  refresh?: boolean;
  /** Only a credential at this pod confirms: no Synap Cloud button. */
  podCredentialOnly?: boolean;
  /** What the server's own session check saw on this request. */
  serverSession: "active" | "none" | "unavailable";
  /** Who is signing in, as the app hinted (`lib/login-hint.ts`). */
  loginHint?: string | null;
  /**
   * The person just signed in to Synap Cloud and picked this pod
   * (`lib/cloud-auto-start.ts`): start Synap Cloud sign-in for them, once.
   */
  autoStartCloud?: boolean;
}

const CATALOGS = { en, fr };

/** Kratos' message id for "the credentials are invalid" (the one wrong-password answer). */
const INVALID_CREDENTIALS_ID = 4000006;

/** This tab's storage, or null where reading it throws (some private modes). */
function tabStorage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function LoginForm({
  returnTo,
  initialFlowId,
  destinationFromFlow = false,
  refresh = false,
  podCredentialOnly = false,
  serverSession,
  loginHint = null,
  autoStartCloud = false,
}: LoginFormProps) {
  const t = useT(CATALOGS);
  const router = useRouter();
  // Synap Cloud sign-in is being started for the person (a waiting panel,
  // with a way to sign in otherwise); `cloudCancelled` is that way, pressed.
  const [autoStarting, setAutoStarting] = useState(false);
  const cloudCancelled = useRef(false);
  // What the flow behind `?flow=` said about this sign-in, kept for that
  // flow id only (`destinationFromFlow`).
  const [fromFlow, setFromFlow] = useState<{
    flowId: string;
    returnTo: string | null;
    refresh: boolean;
  } | null>(null);
  const recovered =
    destinationFromFlow && fromFlow && fromFlow.flowId === initialFlowId
      ? fromFlow
      : null;
  const destination = recovered?.returnTo ?? returnTo;
  const isRefresh = refresh || recovered?.refresh === true;
  // Read by the callbacks below, so learning the destination from the flow
  // does not re-run the mount effect (which would fetch the flow again).
  const destinationRef = useRef(destination);
  useEffect(() => {
    destinationRef.current = destination;
  }, [destination]);
  const reason = podCredentialOnly
    ? t("reason.podOnly", { reason: signInAgainReason(destination) })
    : signInAgainReason(destination);
  const kratosText = useCallback(
    (m: { id?: number | string; text: string }) =>
      m.id === INVALID_CREDENTIALS_ID ? t("kratos.invalidCredentials") : m.text,
    [t]
  );
  const [flow, setFlow] = useState<KratosFlow | null>(null);
  const [flowKind, setFlowKind] = useState<SelfServiceFlowKind>("login");
  // Kratos replaces the account-linking banner with the password error after a
  // wrong password, on the SAME flow id — keep the explanation on screen.
  const [linking, setLinking] = useState<{
    flowId: string;
    email: string | null;
  } | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Signed in, but the session cookie does not reach this address: explain
  // and offer a reload instead of a form that would loop back here.
  const [cookieScope, setCookieScope] = useState(false);
  // Kratos refused a flow for a session whoami would not confirm.
  const [unconfirmed, setUnconfirmed] = useState<WhoamiFailure | null>(null);
  // A rate-limited person may continue once this reaches 0.
  const [pauseLeft, setPauseLeft] = useState(0);
  useEffect(() => {
    if (!unconfirmed) return;
    let left = pauseSeconds(unconfirmed);
    setPauseLeft(left);
    if (left <= 0) return;
    const timer = setInterval(() => {
      left -= 1;
      setPauseLeft(left);
      if (left <= 0) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [unconfirmed]);

  // The destination is always a path on this origin (`lib/safe-return-to.ts`,
  // `flowDestination`), so an in-app navigation is enough and keeps the
  // Next.js bundle.
  const goReturn = useCallback(() => {
    router.replace(destinationRef.current);
    router.refresh();
  }, [router]);

  // Where a federated round trip brings the browser back: this page for a
  // first sign-in, the destination for a re-auth (`loginFlowReturnTo`).
  const flowReturnTo = useCallback(
    (asRefresh: boolean) =>
      loginFlowReturnTo({
        href: window.location.href,
        origin: window.location.origin,
        returnTo: destinationRef.current,
        refresh: asRefresh,
      }),
    []
  );

  // Kratos refused a new flow because this browser is already signed in.
  // Returns true when it left for `returnTo`; otherwise it explains why not.
  const onExistingSession = useCallback((): boolean => {
    if (existingSessionAction(serverSession) === "return") {
      goReturn();
      return true;
    }
    setCookieScope(true);
    return false;
  }, [goReturn, serverSession]);

  // Mount: create or fetch a flow. If Kratos signals an existing session,
  // skip the form entirely and route to `returnTo` — middleware will see the
  // session on the next request.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setLoading(true);
      setError(null);
      try {
        let loaded: KratosFlow;
        let kind: SelfServiceFlowKind = "login";
        if (initialFlowId) {
          // A refused Cloud first sign-in returns here with a REGISTRATION
          // flow id; fetchSelfServiceFlow resolves either kind.
          const r = await fetchSelfServiceFlow(initialFlowId);
          // A recovery / settings id (older kratos.yml) belongs on its own page.
          const elsewhere = pageForFlow(r.kind, initialFlowId);
          if (elsewhere) {
            if (!cancelled) router.replace(elsewhere);
            return;
          }
          loaded = r.flow;
          kind = r.kind as SelfServiceFlowKind;
          if (destinationFromFlow && !cancelled) {
            const to = flowDestination(
              loaded.return_to,
              window.location.origin
            );
            // Before the flow renders: the callbacks read it from the ref.
            if (to) destinationRef.current = to;
            setFromFlow({
              flowId: initialFlowId,
              returnTo: to,
              refresh: loaded.refresh === true,
            });
          }
        } else {
          // A first sign-in returns HERE after a federated (oidc) round trip,
          // where the server sees the session and routes on; a re-auth
          // returns straight to the destination (`loginFlowReturnTo`).
          const r = await createLoginFlow(flowReturnTo(refresh), { refresh });
          if (r.existingSession) {
            if (!cancelled) onExistingSession();
            return;
          }
          if (r.unconfirmed) {
            if (!cancelled) setUnconfirmed(r.unconfirmed);
            return;
          }
          if (!r.flow) throw new Error("Kratos returned no flow");
          loaded = r.flow;
          // Came from Synap Cloud's chooser: press its button for them, once.
          // Every other case (no provider on this flow, already tried in this
          // tab) falls through to the form.
          const body = autoStartCloud ? cloudSignInBody(loaded) : null;
          if (
            body &&
            !cancelled &&
            claimCloudAutoStart(tabStorage(), destinationRef.current)
          ) {
            setAutoStarting(true);
            try {
              const sent = await submitLoginFlow(loaded, body);
              if (cancelled) return;
              // "Sign in another way" pressed meanwhile: the form, not Cloud.
              if (!cloudCancelled.current) {
                if (sent.redirectBrowserTo) {
                  window.location.assign(sent.redirectBrowserTo);
                  return;
                }
                if (sent.session) {
                  goReturn();
                  return;
                }
                // Kratos answered something else: the form, with its words.
                if (sent.flow) loaded = sent.flow;
              }
            } catch {
              /* the form below is the way on */
            }
            if (!cancelled) setAutoStarting(false);
          }
        }
        if (cancelled) return;
        setFlow(loaded);
        setFlowKind(kind);
        setValues(
          withLoginHint(extractInitialValues(loaded), loaded, loginHint)
        );
        const errors = collectErrorMessages(loaded, isStateMessage, kratosText);
        if (errors.length) setError(errors.join(" "));
      } catch (err) {
        if (!cancelled) {
          setError(personError(err, t("error.load")));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    initialFlowId,
    destinationFromFlow,
    // The destination is read through a ref: a new `return` still starts over.
    returnTo,
    loginHint,
    autoStartCloud,
    goReturn,
    onExistingSession,
    refresh,
    router,
    flowReturnTo,
    kratosText,
    t,
  ]);

  // The browser's sign-in ended while Kratos still refuses a new flow for it:
  // ask for one with `refresh=true` (which that refusal cannot block) and
  // show the form. A reload met the same refusal again.
  const signInAgain = useCallback(async () => {
    setUnconfirmed(null);
    setError(null);
    setLoading(true);
    try {
      const r = await createLoginFlow(flowReturnTo(true), { refresh: true });
      if (r.existingSession) {
        onExistingSession();
        return;
      }
      if (r.unconfirmed) {
        setUnconfirmed(r.unconfirmed);
        return;
      }
      if (!r.flow) throw new Error("Kratos returned no flow");
      setFlow(r.flow);
      setFlowKind("login");
      setValues(withLoginHint(extractInitialValues(r.flow), r.flow, loginHint));
    } catch (err) {
      setError(personError(err, t("error.load")));
    } finally {
      setLoading(false);
    }
  }, [loginHint, onExistingSession, flowReturnTo]);

  const submitFlow = useCallback(
    async (submittedValues: Record<string, string>) => {
      if (!flow) return;
      setSubmitting(true);
      setError(null);
      try {
        const r = await submitLoginFlow(flow, submittedValues);
        if (r.session) {
          goReturn();
          return;
        }
        if (r.redirectBrowserTo) {
          // Federated "Continue with Synap Cloud": leave for the Control Plane.
          // The CP round-trips back to the pod's Kratos callback, which sets the
          // session cookie and returns to this page's `return_to` — where mount
          // detects the session and routes on.
          window.location.assign(r.redirectBrowserTo);
          return;
        }
        if (r.flow) {
          setFlow(r.flow);
          setValues((prev) => mergeHiddenValues(prev, r.flow!));
          const errors = collectErrorMessages(
            r.flow,
            isStateMessage,
            kratosText
          );
          if (errors.length) setError(errors.join(" "));
          return;
        }
        if (r.structuralError) {
          // Already authenticated → navigate, do NOT recreate a flow on the
          // same URL (that's the legacy admin-ui's loop bug).
          if (r.structuralError.id === "session_already_available") {
            onExistingSession();
            return;
          }
          if (
            r.structuralError.id &&
            FLOW_RESET_ERROR_IDS.has(r.structuralError.id)
          ) {
            const fresh = await createLoginFlow(flowReturnTo(isRefresh), {
              refresh: isRefresh,
            });
            if (fresh.existingSession) {
              onExistingSession();
              return;
            }
            if (fresh.unconfirmed) {
              setUnconfirmed(fresh.unconfirmed);
              return;
            }
            if (fresh.flow) {
              setFlow(fresh.flow);
              setFlowKind("login");
              setValues((prev) => mergeHiddenValues(prev, fresh.flow!));
              setError(t("error.again"));
              return;
            }
          }
          setError(personError(r.structuralError, t("error.failed")));
        }
      } catch (err) {
        setError(personError(err, t("error.failed")));
      } finally {
        setSubmitting(false);
      }
    },
    [flow, goReturn, onExistingSession, isRefresh, flowReturnTo, kratosText, t]
  );

  const classified = useMemo<SignInState>(
    () => (flow ? classifySignInFlow(flow, flowKind) : { kind: "none" }),
    [flow, flowKind]
  );
  useEffect(() => {
    if (flow && classified.kind === "account_link") {
      setLinking({ flowId: flow.id, email: classified.email });
    }
  }, [flow, classified]);
  const signIn: SignInState =
    classified.kind === "none" && flow && linking?.flowId === flow.id
      ? { kind: "account_link", email: linking.email }
      : classified;

  // Words for the refusal "signed in, but this page can't tell yet".
  const cookieCopy = cookieScopeCopy();

  // The flow is answered by a state panel, not the form.
  const stateView =
    cookieScope ||
    unconfirmed !== null ||
    signIn.kind === "access_required" ||
    signIn.kind === "self_registration_disabled" ||
    (flowKind === "registration" && flow !== null);

  // Start over on a fresh login flow (drops `?flow=`; the mount effect
  // re-runs). A re-auth stays a re-auth: without `refresh=1` a signed-in
  // person would be sent on without confirming it's them.
  const backToSignIn = useCallback(() => {
    setError(null);
    router.replace(
      signInHref(destination, {
        refresh: isRefresh,
        credential: podCredentialOnly ? "pod" : undefined,
      })
    );
  }, [destination, isRefresh, podCredentialOnly, router]);

  const onSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      void submitFlow(values);
    },
    [submitFlow, values]
  );

  if (autoStarting && !cloudCancelled.current) {
    return (
      <SignInCard>
        <div className="flex flex-col gap-4" role="status">
          <div className="flex flex-col gap-1.5">
            <h1 className="font-heading type-title font-medium tracking-tight text-foreground">
              {t("cloudAuto.title")}
            </h1>
            <p className="type-caption leading-relaxed text-foreground/65">
              {t("cloudAuto.body")}
            </p>
          </div>
          <Button
            size="md"
            variant="flat"
            radius="md"
            className="min-h-11 self-start"
            onPress={() => {
              cloudCancelled.current = true;
              setAutoStarting(false);
            }}
          >
            {t("cloudAuto.other")}
          </Button>
        </div>
      </SignInCard>
    );
  }

  return (
    <SignInCard>
      {loading ? (
        <SignInHeader refresh={isRefresh} reason={reason} />
      ) : unconfirmed ? (
        <UnconfirmedPanel
          failure={unconfirmed}
          pauseLeft={pauseLeft}
          onAction={{
            sign_in: () => void signInAgain(),
            continue: goReturn,
            retry: () => window.location.reload(),
          }}
        />
      ) : cookieScope ? (
        <RefusalPanel
          icon={<RefreshCw className="h-5 w-5" strokeWidth={2} />}
          title={cookieCopy.title}
          actionLabel={t("action.reload")}
          onAction={() => window.location.reload()}
        >
          <p>{cookieCopy.body}</p>
        </RefusalPanel>
      ) : signIn.kind === "access_required" ? (
        <RefusalPanel
          icon={<Lock className="h-5 w-5" strokeWidth={2} />}
          title={t("noAccess.title")}
          onAction={backToSignIn}
        >
          <p>{t("noAccess.body")}</p>
          {signIn.email ? (
            <p className="text-foreground/65">
              {t("noAccess.account", { email: signIn.email })}
            </p>
          ) : null}
        </RefusalPanel>
      ) : signIn.kind === "self_registration_disabled" ? (
        <RefusalPanel
          icon={<UserPlus className="h-5 w-5" strokeWidth={2} />}
          title={t("invitationOnly")}
          onAction={backToSignIn}
        />
      ) : flowKind === "registration" && flow ? (
        // pod-admin renders no sign-up form; any other registration error
        // keeps the plain banner with a way back.
        <ErrorPanel
          message={error ?? t("error.unavailable")}
          actionLabel={t("action.back")}
          onRetry={backToSignIn}
        />
      ) : (
        <SignInHeader refresh={isRefresh} reason={reason} />
      )}

      {loading ? (
        <div className="rounded-medium bg-foreground/[0.04] p-4 type-caption text-foreground/65">
          {t("loading")}
        </div>
      ) : stateView ? null : flow ? (
        <FlowFields
          flow={podCredentialOnly ? withoutFederatedSignIn(flow) : flow}
          values={values}
          setValues={setValues}
          onSubmit={onSubmit}
          onSubmitMethod={(method, name, value) => {
            // A method trigger (federated "Continue with Synap Cloud" =
            // oidc) must post ONLY its own method + the hidden fields
            // (csrf_token) — never the empty identifier/password inputs, or
            // Kratos routes to the PASSWORD method and rejects it with
            // "identifier/password missing" (the error in the screenshot).
            const hidden: Record<string, string> = {};
            for (const n of flow?.ui.nodes ?? []) {
              const nm = n.attributes?.name;
              if (typeof nm === "string" && n.attributes?.type === "hidden") {
                const v = n.attributes.value;
                hidden[nm] = typeof v === "string" ? v : "";
              }
            }
            void submitFlow({ ...hidden, method, [name]: value });
          }}
          submitting={submitting}
          error={error}
          linking={signIn.kind === "account_link" ? signIn : null}
        />
      ) : (
        <ErrorPanel
          message={error ?? t("error.unavailable")}
          onRetry={() => router.refresh()}
        />
      )}

      {/* The one door to every way back in that works on this pod. */}
      {!loading && podCredentialOnly ? (
        // Signed in with Synap Cloud and holding nothing for this pod: the
        // password and passkey fields here can never confirm them.
        <NoWayHereYet />
      ) : null}
      {!loading && (!isRefresh || podCredentialOnly) ? (
        <a
          href="/recovery"
          className="self-start rounded-sm type-meta text-foreground/65 underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          {t("help")}
        </a>
      ) : null}
    </SignInCard>
  );
}

interface FlowFieldsProps {
  flow: KratosFlow;
  values: Record<string, string>;
  setValues: (
    updater: (prev: Record<string, string>) => Record<string, string>
  ) => void;
  onSubmit: (e: React.FormEvent) => void;
  onSubmitMethod: (method: string, name: string, value: string) => void;
  submitting: boolean;
  error: string | null;
  /** Kratos account linking: explain WHICH password, and how to reset it. */
  linking: { email: string | null } | null;
}

function SignInHeader({
  refresh = false,
  reason,
}: {
  refresh?: boolean;
  reason: string;
}) {
  const t = useT(CATALOGS);
  return (
    <div className="flex flex-col gap-1.5">
      <h1 className="font-heading type-title font-medium tracking-tight text-foreground">
        {refresh ? t("header.confirm") : t("header.signIn")}
      </h1>
      <p className="type-caption leading-relaxed text-foreground/65">
        {refresh ? reason : t("header.scope")}
      </p>
    </div>
  );
}

/** Kratos refused a flow for a session whoami would not confirm: why, and the one way on. */
function UnconfirmedPanel({
  failure,
  pauseLeft,
  onAction,
}: {
  failure: WhoamiFailure;
  pauseLeft: number;
  onAction: Record<
    ReturnType<typeof unconfirmedSessionCopy>["action"],
    () => void
  >;
}) {
  const copy = unconfirmedSessionCopy(failure, pauseLeft);
  return (
    <RefusalPanel
      icon={
        copy.action === "sign_in" ? (
          <ShieldCheck className="h-5 w-5" strokeWidth={2} />
        ) : (
          <RefreshCw className="h-5 w-5" strokeWidth={2} />
        )
      }
      title={copy.title}
      actionLabel={copy.actionLabel}
      actionDisabled={copy.action === "continue" && pauseLeft > 0}
      onAction={onAction[copy.action]}
    >
      {/* The countdown changes every second: not announced each time. */}
      <p aria-live="off">{copy.body}</p>
    </RefusalPanel>
  );
}

/**
 * An EXPLAIN state: the user cannot fix this from the form, so say why and
 * what to do, with one way back. Not an error banner — nothing failed. Focus
 * moves to its heading when it appears, so a keyboard or screen-reader user
 * lands on what changed.
 */
function RefusalPanel({
  icon,
  title,
  children,
  onAction,
  actionLabel,
  actionDisabled = false,
}: {
  icon: React.ReactNode;
  title: string;
  children?: React.ReactNode;
  onAction: () => void;
  actionLabel?: string;
  actionDisabled?: boolean;
}) {
  const t = useT(CATALOGS);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, [title]);
  return (
    <div className="flex flex-col gap-4" role="status">
      <div className="flex items-start gap-3">
        <span
          aria-hidden
          className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-medium bg-foreground/[0.06] text-foreground/75"
        >
          {icon}
        </span>
        <h1
          ref={heading}
          tabIndex={-1}
          className="font-heading text-lg font-medium leading-snug tracking-tight text-foreground outline-none"
        >
          {title}
        </h1>
      </div>
      {children ? (
        <div className="flex flex-col gap-2 text-sm leading-relaxed text-foreground/70">
          {children}
        </div>
      ) : null}
      <Button
        size="md"
        color="primary"
        radius="md"
        className="min-h-11 self-start"
        isDisabled={actionDisabled}
        onPress={onAction}
      >
        {actionLabel ?? t("action.back")}
      </Button>
    </div>
  );
}

function AccountLinkNotice({ email }: { email: string | null }) {
  const t = useT(CATALOGS);
  return (
    <div
      className="flex flex-col gap-2 rounded-medium bg-primary/10 p-3 type-caption leading-relaxed text-foreground/80 ring-1 ring-inset ring-primary/25"
      role="status"
    >
      <div className="flex items-start gap-2">
        <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
        <p>{t("link.known", { email: email ?? t("link.yourEmail") })}</p>
      </div>
      <p className="pl-6 text-foreground/60">
        {t("link.forgot")}{" "}
        <code className="font-mono type-meta text-foreground/80">
          synap users reset-password {email ?? "<email>"}
        </code>
        .
      </p>
    </div>
  );
}

/**
 * Human name for an oidc provider button. Prefers the provider `label` Kratos
 * carries in `node.meta.label.text` (e.g. "Synap Cloud", set in the pod's
 * kratos.yml), and maps the built-in `cp` provider id to "Synap Cloud" so the
 * button reads correctly even before a config refresh — never the raw id.
 */
function providerButtonLabel(
  node: KratosFlow["ui"]["nodes"][number],
  t: TFunction<typeof en>
): string {
  const value =
    typeof node.attributes?.value === "string" ? node.attributes.value : "";
  const metaText = node.meta?.label?.text?.trim();
  const name =
    metaText && metaText.toLowerCase() !== value.toLowerCase()
      ? metaText
      : value.toLowerCase() === "cp"
        ? "Synap Cloud"
        : value || "Synap Cloud";
  // Kratos' meta text is sometimes already a full CTA ("Sign in with …") —
  // don't double-prefix it.
  if (/^(sign in|continue|log in)/i.test(name)) {
    // Already a full English CTA from Kratos: Synap Cloud's gets our own words.
    return value.toLowerCase() === "cp"
      ? t("provider.continue", { name: "Synap Cloud" })
      : name;
  }
  return t("provider.continue", { name });
}

function FlowFields({
  flow,
  values,
  setValues,
  onSubmit,
  onSubmitMethod,
  submitting,
  error,
  linking,
}: FlowFieldsProps) {
  const t = useT(CATALOGS);
  // Connection handoff is available to every Pod member, not only operators.
  // Render every Pod-configured Kratos method (password, passkey, OIDC, …)
  // rather than silently stranding members who do not use a password.
  const inputs = flow.ui.nodes.filter((n) => n.type === "input");

  return (
    <form className="flex flex-col gap-4" onSubmit={onSubmit}>
      {linking ? <AccountLinkNotice email={linking.email} /> : null}
      {error ? <ResourceRowError message={error} /> : null}

      {inputs.map((node, idx) => {
        const attrs = node.attributes ?? {};
        const name = attrs.name;
        if (typeof name !== "string") return null;
        const type = (attrs.type as string) || "text";
        if (type === "button" || type === "submit") {
          // Password remains the ordinary form submission below. Other Kratos
          // method triggers carry their exact name/value pair to the flow.
          //
          // Skip WebAuthn/passkey triggers: pod-admin has no WebAuthn ceremony
          // (no navigator.credentials, no @synap-core/auth-ui), so clicking one
          // POSTs the password-shaped form and Kratos rejects it with
          // "identifier missing, password missing". The codebase rule is that an
          // enabled but non-functional trigger is worse than an absent option;
          // the real fix (wiring runPasskeyLogin from @synap-core/auth-ui) is a
          // follow-up.
          if (
            node.group === "password" ||
            (name === "method" && attrs.value === "password") ||
            node.group === "webauthn" ||
            node.group === "passkey" ||
            name.includes("passkey")
          ) {
            return null;
          }
          const value = typeof attrs.value === "string" ? attrs.value : "";
          // Federated method (oidc) — carry the flow's method so the submit
          // routes to it, and render the provider's human name ("Synap Cloud")
          // rather than the raw provider id ("cp").
          const method = node.group ?? "oidc";
          return (
            <Button
              key={`${name}-${idx}`}
              type="button"
              variant="flat"
              radius="md"
              isDisabled={submitting}
              onPress={() => onSubmitMethod(method, name, value)}
            >
              {providerButtonLabel(node, t)}
            </Button>
          );
        }
        if (type === "hidden") {
          return (
            <input
              key={`${name}-${idx}`}
              type="hidden"
              name={name}
              value={values[name] ?? ""}
              readOnly
            />
          );
        }
        const label =
          typeof attrs.label === "string"
            ? attrs.label
            : name === "identifier"
              ? t("field.email")
              : name === "password"
                ? t("field.password")
                : name
                    .replace(/^traits\./, "")
                    .replace(/_/g, " ")
                    .replace(/\b\w/g, (c) => c.toUpperCase());
        return (
          <Input
            key={`${name}-${idx}`}
            label={String(label)}
            name={name}
            type={
              type === "password"
                ? "password"
                : type === "email"
                  ? "email"
                  : "text"
            }
            value={values[name] ?? ""}
            onValueChange={(v) => setValues((prev) => ({ ...prev, [name]: v }))}
            isRequired={attrs.required === true}
            autoComplete={autoCompleteFor(name)}
            size="sm"
            radius="md"
            variant="flat"
          />
        );
      })}

      <Button
        type="submit"
        color="primary"
        radius="md"
        size="md"
        className="mt-2"
        isDisabled={submitting}
        isLoading={submitting}
      >
        {submitting
          ? t("submit.working")
          : linking
            ? t("submit.link")
            : t("submit.signIn")}
      </Button>
    </form>
  );
}

function ErrorPanel({
  message,
  onRetry,
  actionLabel,
}: {
  message: string;
  onRetry: () => void;
  /** A way out that is not "read it again": drawn as its own button. */
  actionLabel?: string;
}) {
  if (!actionLabel)
    return <ResourceRowError message={message} onRetry={onRetry} />;
  return (
    <div className="flex flex-col gap-3">
      <ResourceRowError message={message} />
      <Button
        size="sm"
        variant="flat"
        radius="md"
        className="min-h-11"
        onPress={onRetry}
      >
        {actionLabel}
      </Button>
    </div>
  );
}

function autoCompleteFor(name: string): string | undefined {
  if (name === "password") return "current-password";
  if (name === "identifier" || name === "traits.email" || name === "email") {
    return "email";
  }
  if (name === "traits.name" || name === "name") return "name";
  return undefined;
}
