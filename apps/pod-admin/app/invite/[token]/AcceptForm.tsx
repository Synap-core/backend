"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ReceiverShell } from "../../_lib/receiver-shell";
import { CopyButton } from "../../_lib/copy-button";
import { Button, CardBody, Input, Tab, Tabs } from "@heroui/react";
import { AlertCircle, CheckCircle2, Cloud, UserPlus } from "lucide-react";
import {
  resolveSignInWayLabel,
  type SignInWay,
} from "@synap-core/types/vocabulary";
import {
  collectErrorMessages,
  createBrowserFlow,
  createLoginFlow,
  extractInitialValues,
  FLOW_RESET_ERROR_IDS,
  mergeHiddenValues,
  passwordLoginBody,
  signOutInPlace,
  submitLoginFlow,
  submitSelfServiceFlow,
  whoami,
  type KratosFlow,
  type KratosSession,
} from "../../../lib/kratos-flow";
import {
  createPasskey,
  isPasskeySupported,
  type PasskeyPlacement,
} from "../../../lib/passkey";
import { PasskeyPlacementMenu } from "../../_lib/passkey-placement/passkey-placement-menu";
import {
  joinWithPasskey,
  joinWithSynapCloud,
  orderJoinWays,
  type CloudNotice,
  type JoinDeps,
  type JoinOutcome,
} from "./join-ways";
import { trpc } from "../../../lib/trpc";
import { podUrl, podUrlOrNull } from "../../../lib/pod-address";
import { finishSetupHref } from "./finish-setup-door";
import { signInHref } from "../../../lib/sign-in-href";
import {
  joinedDoors,
  MOBILE_FALLBACK,
  type JoinedDoor,
} from "../../../lib/open-in";
import { ExitLink, useIsPhone } from "../../../lib/exit-link";
import { inviteT } from "./copy";
import { openableApps, TeamApps, useTeamApps } from "./team-apps";
import {
  acceptInviteRefusal,
  acceptLabel,
  createAccountRefusal,
  readerLanding,
  type SharedRecord,
  inviteLine,
  inviteExpiryParts,
  inviteSpacesLine,
  inviteTitle,
  isOwnershipSubject,
  givenSpacesLine,
  type GivenSpace,
  joinedHeadline,
  type AcceptRefusal,
  type InviteSubject,
} from "./invite-outcome";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { personError } from "../../_lib/person-error";

type InvitePreview =
  | {
      expired: false;
      type: "workspace" | "pod" | "project" | "page";
      inviterName: string;
      role: string;
      email: string;
      expiresAt: Date;
      workspaceName?: string;
      /** A pod invite: the spaces it gives. */
      spaceNames?: string[] | null;
      spaces?: GivenSpace[] | null;
      /** A record shared by email (`project`). */
      resourceTitle?: string | null;
      resource?: SharedRecord | null;
      /** One page shared by name (`page`). */
      shareId?: string;
    }
  | { expired: true };

type OpenInvite = Extract<InvitePreview, { expired: false }>;

type PageState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "not-found" }
  | { status: "expired" }
  | {
      status: "ready";
      preview: OpenInvite;
      session: KratosSession | null;
    }
  /**
   * Joined. `signedIn`: this browser holds a pod session (sign-in path, or the
   * new account's automatic sign-in worked), so the console is one click away.
   * `way`: how the account was made here (absent: an existing account).
   */
  | {
      status: "done";
      subject: InviteSubject;
      email: string;
      signedIn: boolean;
      way?: SignInWay;
      /** They were a member before they opened this link. */
      already?: boolean;
    };

/** Join (make the account) or sign in with an account this pod already has. */
type AcceptMode = "join" | "sign-in";

/** The real Kratos calls behind the passkey and Synap Cloud ways. */
const JOIN_DEPS: JoinDeps = {
  createFlow: (returnTo) => createBrowserFlow("registration", returnTo),
  submit: submitSelfServiceFlow,
  createPasskey,
};

/**
 * Synap Cloud leaves this page and comes back to it (`?joined=synap_cloud`)
 * after the pod accepted the invite, which is then gone. What only the invite
 * knew (who invited, what was shared) is kept for that return, in this tab.
 * It never says that the person joined: `DeadInvite` asks the pod. Kept after
 * it is read, so a reload, or the page drawn again in the person's saved
 * language, says the same.
 */
const CLOUD_RETURN_KEY = (token: string) => `synap:invite-join:${token}`;
const JOINED_PARAM = "joined";

function rememberCloudJoin(token: string, subject: OpenInvite): void {
  try {
    sessionStorage.setItem(
      CLOUD_RETURN_KEY(token),
      JSON.stringify({
        type: subject.type,
        inviterName: subject.inviterName,
        role: subject.role,
        workspaceName: subject.workspaceName,
        spaceNames: subject.spaceNames,
        spaces: subject.spaces,
        resourceTitle: subject.resourceTitle,
        resource: subject.resource,
        shareId: subject.shareId,
        email: subject.email,
      })
    );
  } catch {
    /* storage unavailable: see above */
  }
}

function recallCloudJoin(
  token: string
): (InviteSubject & { email: string }) | null {
  try {
    const raw = sessionStorage.getItem(CLOUD_RETURN_KEY(token));
    return raw ? (JSON.parse(raw) as InviteSubject & { email: string }) : null;
  } catch {
    return null;
  }
}

/** The pod's own host (the API), not the console host this page is served on. */
function podApiHost(): string | undefined {
  try {
    const pod = podUrlOrNull();
    return pod ? new URL(pod).host : undefined;
  } catch {
    return undefined;
  }
}

export function AcceptForm({
  token,
  podHost,
  cloudSignIn,
  cloudNotice = null,
}: {
  token: string;
  podHost?: string;
  /** The pod offers "Continue with Synap Cloud" (discovery, read server-side). */
  cloudSignIn: boolean;
  /** Why it does not, when the admin turned it off or it is broken. */
  cloudNotice?: CloudNotice | null;
}) {
  const [state, setState] = useState<PageState>({ status: "loading" });
  const [mode, setMode] = useState<AcceptMode>("join");
  const joinedVia = useSearchParams().get(JOINED_PARAM);
  // Set when "Create account" found an account for this email already: the
  // person is moved to "Sign in" and told why.
  const [accountExists, setAccountExists] = useState(false);
  // What failed and can be retried in place (the terminal refusals change the
  // page state instead).
  const [acceptError, setAcceptError] = useState<string | null>(null);

  const previewQuery = trpc.workspaces.previewInvite.useQuery(
    { token },
    { retry: 1, staleTime: Infinity }
  );

  const acceptMutation = trpc.workspaces.acceptInvite.useMutation();

  const done = useCallback(
    (preview: OpenInvite, signedIn: boolean, way?: SignInWay) => {
      // A record shared by email: a signed-in guest lands on it, read-only.
      const landing = readerLanding(preview);
      if (signedIn && landing) {
        window.location.assign(landing);
        return;
      }
      setState({
        status: "done",
        subject: preview,
        email: preview.email,
        signedIn,
        ...(way ? { way } : {}),
      });
    },
    []
  );

  /** One place a refusal becomes what the page shows. */
  const refuse = useCallback(
    async (refusal: AcceptRefusal, preview: OpenInvite) => {
      switch (refusal.kind) {
        case "not-found":
          setState({ status: "not-found" });
          return;
        case "expired":
          setState({ status: "expired" });
          return;
        case "wrong-account":
          setState({ status: "ready", preview, session: await whoami() });
          return;
        case "account-exists":
          setAccountExists(true);
          setMode("sign-in");
          return;
        case "retry":
          setAcceptError(refusal.message);
          return;
      }
    },
    []
  );

  const accept = useCallback(
    async (preview: OpenInvite) => {
      setAcceptError(null);
      try {
        const accepted = await acceptMutation.mutateAsync({ token });
        // The seats the pod answers are the ones held now: a space may have
        // closed since the page was read, or the person already had a seat.
        done(
          accepted.type === "pod" && accepted.spaces
            ? { ...preview, spaces: accepted.spaces }
            : preview,
          true
        );
      } catch (err) {
        await refuse(acceptInviteRefusal(err), preview);
      }
    },
    [acceptMutation, token, done, refuse]
  );

  // Called by LoginPanel when it discovers an existing Kratos session during
  // flow init — bypasses AcceptForm's whoami() which may have returned null on
  // first render. We re-evaluate state with the real session so the email-match
  // guard runs before any acceptance attempt.
  const onSessionDetected = useCallback((session: KratosSession) => {
    setState((prev) => {
      if (prev.status !== "ready") return prev;
      return { ...prev, session };
    });
  }, []);

  useEffect(() => {
    if (previewQuery.isLoading) return;
    // A run that a newer one replaced, or that ends after the person joined,
    // says nothing: it would draw the form or a dead link over "you're in".
    let live = true;
    const settle = (next: PageState) =>
      setState((prev) => (!live || prev.status === "done" ? prev : next));
    void (async () => {
      if (previewQuery.isError) {
        settle({ status: "error" });
        return;
      }
      const preview = previewQuery.data;
      if (!preview) {
        settle({ status: "not-found" });
        return;
      }
      if (preview.expired) {
        settle({ status: "expired" });
        return;
      }
      const session = await whoami();
      settle({ status: "ready", preview, session });
    })();
    return () => {
      live = false;
    };
  }, [previewQuery.isLoading, previewQuery.isError, previewQuery.data]);

  if (state.status === "loading")
    return (
      <Shell podHost={podHost}>
        <LoadingBody />
      </Shell>
    );
  if (state.status === "error")
    return (
      <Shell podHost={podHost}>
        <ErrorBody
          onRetry={() => {
            setState({ status: "loading" });
            void previewQuery.refetch();
          }}
        />
      </Shell>
    );
  if (state.status === "not-found")
    return (
      <Shell podHost={podHost}>
        <DeadInvite
          token={token}
          justJoined={joinedVia === "synap_cloud"}
          onMember={setState}
        />
      </Shell>
    );
  if (state.status === "expired")
    return (
      <Shell podHost={podHost}>
        <ExpiredBody />
      </Shell>
    );
  if (state.status === "done")
    return (
      <Shell podHost={podHost}>
        <DoneBody
          subject={state.subject}
          email={state.email}
          signedIn={state.signedIn}
          way={state.way}
          already={state.already}
        />
      </Shell>
    );

  const { preview, session } = state;

  // Signed in, but as someone the invite does not name.
  const sessionEmail = session?.identity.traits?.email;
  if (session && sessionEmail?.toLowerCase() !== preview.email.toLowerCase()) {
    return (
      <Shell podHost={podHost}>
        <WrongAccountBody
          inviteEmail={preview.email}
          signedInAs={sessionEmail}
          onSignedOut={() =>
            setState({ status: "ready", preview, session: null })
          }
        />
      </Shell>
    );
  }

  // Signed in as the invited person → one-click accept
  if (session) {
    return (
      <Shell podHost={podHost}>
        <InviteHeader preview={preview} />
        {acceptError ? <ResourceRowError message={acceptError} /> : null}
        <Button
          color="primary"
          radius="md"
          size="md"
          isLoading={acceptMutation.isPending}
          onPress={() => void accept(preview)}
        >
          {acceptLabel(preview)}
        </Button>
      </Shell>
    );
  }

  // Not signed in → make the account here (one of three ways) or sign in.
  const returnHere = `/invite/${encodeURIComponent(token)}`;
  return (
    <Shell podHost={podHost}>
      <InviteHeader preview={preview} />
      {mode === "join" ? (
        <JoinWays
          token={token}
          preview={preview}
          cloudSignIn={cloudSignIn}
          cloudNotice={cloudNotice}
          onJoined={(signedIn, way) => done(preview, signedIn, way)}
          onRefused={(refusal) => void refuse(refusal, preview)}
          onSignedIn={async () =>
            setState({ status: "ready", preview, session: await whoami() })
          }
        />
      ) : (
        <>
          {accountExists ? (
            <p
              role="status"
              className="type-caption leading-relaxed text-foreground/70"
            >
              {inviteT()("form.accountExists")}{" "}
              <a
                href={`/recovery?return=${encodeURIComponent(returnHere)}`}
                className="text-foreground/85 underline underline-offset-2"
              >
                {inviteT()("form.resetIt")}
              </a>
            </p>
          ) : null}
          <LoginPanel
            inviteEmail={preview.email}
            focusPassword={accountExists}
            onSuccess={() => accept(preview)}
            onSessionDetected={onSessionDetected}
            acceptError={acceptError}
            isAccepting={acceptMutation.isPending}
          />
        </>
      )}
      <QuietSwitch
        label={
          mode === "join"
            ? inviteT()("form.switchToSignIn")
            : inviteT()("form.switchToJoin")
        }
        onPress={() => setMode(mode === "join" ? "sign-in" : "join")}
      />
    </Shell>
  );
}

function QuietSwitch({
  label,
  onPress,
}: {
  label: string;
  onPress: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onPress}
      className="inline-flex min-h-10 items-center self-start type-caption text-foreground/70 underline-offset-2 hover:text-foreground hover:underline"
    >
      {label}
    </button>
  );
}

// ─── Join ways ───────────────────────────────────────────────────────────────

/**
 * The three ways to make the account (decision B2), as chips with a default:
 * Synap Cloud when the pod offers it, else a passkey on a device that can make
 * one, else a password (`orderJoinWays`). Labels come from the vocabulary door.
 */
function JoinWays({
  token,
  preview,
  cloudSignIn,
  cloudNotice,
  onJoined,
  onRefused,
  onSignedIn,
}: {
  token: string;
  preview: OpenInvite;
  cloudSignIn: boolean;
  cloudNotice: CloudNotice | null;
  onJoined: (signedIn: boolean, way: SignInWay) => void;
  onRefused: (refusal: AcceptRefusal) => void;
  onSignedIn: () => Promise<void>;
}) {
  // Known only in the browser; null until then (no flash of a wrong default).
  const [passkeyOk, setPasskeyOk] = useState<boolean | null>(null);
  const [chosen, setChosen] = useState<SignInWay | null>(null);
  // Set when the person's own try found Kratos has Cloud off, whatever
  // discovery said: the way goes away and the notice says why.
  const [cloudRefused, setCloudRefused] = useState(false);
  useEffect(() => setPasskeyOk(isPasskeySupported()), []);

  const { ways, defaultWay } = orderJoinWays({
    passkeyOk: passkeyOk === true,
    cloudSignIn: cloudSignIn && !cloudRefused,
  });
  const notice: CloudNotice | null = cloudRefused
    ? "sign_in_unavailable"
    : cloudNotice;
  const way: SignInWay = chosen && ways.includes(chosen) ? chosen : defaultWay;

  const panel = (w: SignInWay) =>
    w === "passkey" ? (
      <PasskeyPanel
        token={token}
        inviteEmail={preview.email}
        onJoined={() => onJoined(true, "passkey")}
        onSignedIn={onSignedIn}
      />
    ) : w === "synap_cloud" ? (
      <CloudPanel
        token={token}
        preview={preview}
        onSignedIn={onSignedIn}
        onCloudOff={() => setCloudRefused(true)}
      />
    ) : (
      <RegisterPanel
        token={token}
        inviteEmail={preview.email}
        onSuccess={(signedIn) => onJoined(signedIn, "password")}
        onRefused={onRefused}
      />
    );

  if (passkeyOk === null) {
    return (
      <div className="h-40 rounded-md bg-foreground/[0.04] shimmer-pulse" />
    );
  }
  return (
    <div className="flex flex-col">
      {notice ? (
        <p
          role="status"
          className="mb-3 type-caption leading-relaxed text-foreground/70"
        >
          {inviteT()(`cloud.off.${notice}`, {
            passkey: passkeyOk ? "yes" : "no",
          })}
        </p>
      ) : null}
      {ways.length > 1 ? (
        <Tabs
          aria-label={inviteT()("form.howToJoin")}
          variant="solid"
          radius="full"
          size="sm"
          selectedKey={way}
          onSelectionChange={(key) => setChosen(key as SignInWay)}
          classNames={{ panel: "px-0 pb-0 pt-2" }}
        >
          {ways.map((w) => (
            <Tab key={w} title={resolveSignInWayLabel(w)}>
              {panel(w)}
            </Tab>
          ))}
        </Tabs>
      ) : (
        panel(way)
      )}
    </div>
  );
}

/** The page's own address with `?joined=<way>`: where Kratos sends the browser back. */
function joinReturnTo(token: string, way: SignInWay): string {
  const url = new URL(
    `/invite/${encodeURIComponent(token)}`,
    window.location.origin
  );
  url.searchParams.set(JOINED_PARAM, way);
  return url.toString();
}

/** What a join attempt that did not finish here means for the panel. */
async function settle(
  outcome: JoinOutcome,
  on: {
    joined: () => void;
    signedIn: () => Promise<void>;
    error: (message: string) => void;
    /** Only a Cloud try can find Kratos has the method off. */
    cloudOff?: () => void;
    /** The passkey prompt ended with no passkey (never left silent). */
    cancelled?: (detail: string | null) => void;
  }
): Promise<void> {
  switch (outcome.kind) {
    case "joined":
      on.joined();
      return;
    case "redirect":
      window.location.assign(outcome.to);
      return;
    case "signed-in":
      await on.signedIn();
      return;
    case "cloud-off":
      on.cloudOff?.();
      return;
    case "refused":
      on.error(outcome.message);
      return;
    case "cancelled":
      on.cancelled?.(outcome.detail);
      return;
  }
}

/** The pod's sign-in did not answer (join and sign-in alike). */
const signInUnreachable = (): string => inviteT()("refusal.signInUnreachable");

function PasskeyPanel({
  token,
  inviteEmail,
  onJoined,
  onSignedIn,
}: {
  token: string;
  inviteEmail: string;
  onJoined: () => void;
  onSignedIn: () => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [cancelled, setCancelled] = useState<{ detail: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // The passkey is made from the menu's answer ("Where should this passkey
  // live?"), never by pressing Enter: the answer is the press WebAuthn needs.
  const join = async (placement: PasskeyPlacement) => {
    setError(null);
    setCancelled(null);
    setSubmitting(true);
    try {
      const outcome = await joinWithPasskey(
        {
          token,
          email: inviteEmail,
          name: name.trim(),
          returnTo: joinReturnTo(token, "passkey"),
          placement,
        },
        JOIN_DEPS
      );
      await settle(outcome, {
        joined: onJoined,
        signedIn: onSignedIn,
        error: setError,
        cancelled: (detail) =>
          setCancelled({
            detail:
              detail ??
              inviteT()("form.passkeyNoReason", {
                browser: navigator.userAgent,
              }),
          }),
      });
    } catch {
      setError(signInUnreachable());
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => e.preventDefault()}>
      {error ? <ResourceRowError message={error} /> : null}
      {cancelled ? (
        <ResourceRowError
          message={inviteT()("join.passkeyCancelled")}
          hint={
            <CopyButton
              text={cancelled.detail}
              label={inviteT()("form.copyDetails")}
              variant="light"
            />
          }
        />
      ) : null}
      <Input
        label={inviteT()("form.email")}
        type="email"
        value={inviteEmail}
        isReadOnly
        size="sm"
        radius="md"
        variant="flat"
        classNames={{ input: "text-foreground/65" }}
      />
      <Input
        label={inviteT()("form.name")}
        type="text"
        placeholder={inviteT()("form.namePlaceholder")}
        value={name}
        onValueChange={setName}
        autoComplete="name"
        description={inviteT()("form.nameWhy")}
        isRequired
        size="sm"
        radius="md"
        variant="flat"
      />
      <PasskeyPlacementMenu
        button={{ color: "primary", radius: "md", size: "md" }}
        isLoading={submitting}
        isDisabled={!name.trim()}
        onChoose={(placement) => void join(placement)}
      >
        {resolveSignInWayLabel("passkey", "action")}
      </PasskeyPlacementMenu>
    </form>
  );
}

function CloudPanel({
  token,
  preview,
  onSignedIn,
  onCloudOff,
}: {
  token: string;
  preview: OpenInvite;
  onSignedIn: () => Promise<void>;
  /** Kratos does not run Synap Cloud here: the way is withdrawn. */
  onCloudOff: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  // The email is drawn in bold, wherever the language puts it.
  const [cloudUseBefore = "", cloudUseAfter = ""] = inviteT()("form.cloudUse", {
    email: preview.email,
  }).split(preview.email);

  // Asked from the pod's server while the person reads: no wait at the press.
  // Only an answer already in hand is used; a slow, failed or unknown one is
  // no prompt (the person lands on sign-in). Never shown on the page.
  const accountStatus = trpc.workspaces.inviteAccountStatus.useQuery(
    { token },
    { retry: false, staleTime: Infinity }
  );

  const go = async () => {
    setError(null);
    setLeaving(true);
    rememberCloudJoin(token, preview);
    try {
      const outcome = await joinWithSynapCloud(
        {
          token,
          returnTo: joinReturnTo(token, "synap_cloud"),
          email: preview.email,
          ...(accountStatus.data?.hasAccount === false
            ? { prompt: "create" as const }
            : {}),
        },
        JOIN_DEPS
      );
      await settle(outcome, {
        joined: () => undefined,
        signedIn: onSignedIn,
        error: setError,
        cloudOff: onCloudOff,
      });
      // The browser is leaving for Synap Cloud: keep the button busy.
      if (outcome.kind !== "redirect") setLeaving(false);
    } catch {
      setError(signInUnreachable());
      setLeaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {error ? <ResourceRowError message={error} /> : null}
      <p className="type-caption leading-relaxed text-foreground/70">
        {cloudUseBefore}
        <span className="font-medium text-foreground/85">{preview.email}</span>
        {cloudUseAfter}
      </p>
      <Button
        color="primary"
        radius="md"
        size="md"
        isLoading={leaving}
        onPress={() => void go()}
      >
        {resolveSignInWayLabel("synap_cloud", "action")}
      </Button>
    </div>
  );
}

// ─── Register panel ──────────────────────────────────────────────────────────

/**
 * Sign the new account in, so the done screen can open the console as them.
 * `passwordLoginBody` posts only the hidden fields + the password method.
 * `false` when it did not work: the account exists and the invite
 * is accepted either way, the person signs in later.
 */
async function signInNewAccount(
  identifier: string,
  password: string
): Promise<boolean> {
  try {
    const started = await createLoginFlow();
    // A session already in this browser counts only if it is this account
    // (an inviter testing their own invite is signed in as themselves).
    if (started.existingSession) {
      const held = started.existingSession.identity.traits?.email;
      return held?.toLowerCase() === identifier.toLowerCase();
    }
    if (!started.flow) return false;
    const r = await submitLoginFlow(
      started.flow,
      passwordLoginBody(started.flow, identifier, password)
    );
    return Boolean(r.session);
  } catch {
    return false;
  }
}

/** The pod's own rule (`/setup/accept-invite`), said before it is broken. */
const MIN_PASSWORD = 8;

function RegisterPanel({
  token,
  inviteEmail,
  onSuccess,
  onRefused,
}: {
  token: string;
  inviteEmail: string;
  /** `signedIn`: the new account's automatic sign-in worked. */
  onSuccess: (signedIn: boolean) => void;
  onRefused: (refusal: AcceptRefusal) => void;
}) {
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      setError(null);
      setSubmitting(true);
      let res: Response;
      try {
        res = await fetch(`${podUrl()}/api/hub/setup/accept-invite`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: inviteEmail,
            password,
            name: name.trim(),
            inviteToken: token,
          }),
        });
      } catch {
        const refusal = createAccountRefusal(null, null);
        if (refusal.kind === "retry") setError(refusal.message);
        setSubmitting(false);
        return;
      }
      try {
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as {
            error?: string;
            code?: string;
          } | null;
          const refusal = createAccountRefusal(res.status, body);
          if (refusal.kind === "retry") setError(refusal.message);
          else onRefused(refusal);
          return;
        }
        onSuccess(await signInNewAccount(inviteEmail, password));
      } finally {
        setSubmitting(false);
      }
    },
    [inviteEmail, password, name, token, onSuccess, onRefused]
  );

  return (
    <form className="flex flex-col gap-4" onSubmit={onSubmit}>
      {error ? <ResourceRowError message={error} /> : null}
      <Input
        label={inviteT()("form.email")}
        type="email"
        value={inviteEmail}
        isReadOnly
        size="sm"
        radius="md"
        variant="flat"
        classNames={{ input: "text-foreground/65" }}
      />
      <Input
        label={inviteT()("form.name")}
        type="text"
        placeholder={inviteT()("form.namePlaceholder")}
        value={name}
        onValueChange={setName}
        autoComplete="name"
        description={inviteT()("form.nameWhy")}
        isRequired
        size="sm"
        radius="md"
        variant="flat"
      />
      <Input
        label={inviteT()("form.password")}
        type="password"
        value={password}
        onValueChange={setPassword}
        autoComplete="new-password"
        description={inviteT()("form.passwordMin", { n: MIN_PASSWORD })}
        isRequired
        size="sm"
        radius="md"
        variant="flat"
      />
      <Button
        type="submit"
        color="primary"
        radius="md"
        size="md"
        isLoading={submitting}
        isDisabled={!name.trim() || password.length < MIN_PASSWORD}
      >
        {submitting
          ? inviteT()("form.creating")
          : resolveSignInWayLabel("password", "action")}
      </Button>
    </form>
  );
}

// ─── Login panel ─────────────────────────────────────────────────────────────

function LoginPanel({
  inviteEmail,
  focusPassword,
  onSuccess,
  onSessionDetected,
  acceptError,
  isAccepting,
}: {
  inviteEmail: string;
  /** Put the cursor in the password (the person was just sent here). */
  focusPassword: boolean;
  onSuccess: () => Promise<void>;
  onSessionDetected: (session: KratosSession) => void;
  acceptError: string | null;
  isAccepting: boolean;
}) {
  const [flow, setFlow] = useState<KratosFlow | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const r = await createLoginFlow();
        if (cancelled) return;
        if (r.existingSession) {
          // Notify parent to re-evaluate with the real session — DO NOT call
          // onSuccess() here because the email-match guard hasn't run yet.
          onSessionDetected(r.existingSession);
          return;
        }
        if (!r.flow) throw new Error("No flow returned");
        const initial = {
          ...extractInitialValues(r.flow),
          identifier: inviteEmail,
        };
        setFlow(r.flow);
        setValues(initial);
      } catch {
        if (!cancelled) setError(signInUnreachable());
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [inviteEmail, onSessionDetected]);

  const onSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (!flow) return;
      setSubmitting(true);
      setError(null);
      try {
        const r = await submitLoginFlow(
          flow,
          passwordLoginBody(flow, inviteEmail, values["password"] ?? "")
        );
        if (r.session) {
          await onSuccess();
          return;
        }
        if (r.flow) {
          setFlow(r.flow);
          setValues((prev) => mergeHiddenValues(prev, r.flow!));
          const errs = collectErrorMessages(r.flow);
          if (errs.length) setError(errs.join(" "));
          return;
        }
        if (r.structuralError) {
          if (r.structuralError.id === "session_already_available") {
            await onSuccess();
            return;
          }
          if (
            r.structuralError.id &&
            FLOW_RESET_ERROR_IDS.has(r.structuralError.id)
          ) {
            const fresh = await createLoginFlow();
            if (fresh.flow) {
              setFlow(fresh.flow);
              setValues((prev) => mergeHiddenValues(prev, fresh.flow!));
              setError(inviteT()("refusal.signInAgain"));
            }
            return;
          }
          setError(
            personError(r.structuralError, inviteT()("refusal.signInFailed"))
          );
        }
      } catch {
        setError(signInUnreachable());
      } finally {
        setSubmitting(false);
      }
    },
    [flow, values, inviteEmail, onSuccess]
  );

  if (loading) {
    return (
      <div className="h-24 rounded-md bg-foreground/[0.04] shimmer-pulse" />
    );
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={onSubmit}>
      {error || acceptError ? (
        <ResourceRowError message={error ?? acceptError!} />
      ) : null}
      <Input
        label={inviteT()("form.email")}
        type="email"
        value={inviteEmail}
        isReadOnly
        size="sm"
        radius="md"
        variant="flat"
        classNames={{ input: "text-foreground/65" }}
      />
      <Input
        label={inviteT()("form.password")}
        type="password"
        value={values["password"] ?? ""}
        onValueChange={(v) => setValues((p) => ({ ...p, password: v }))}
        autoComplete="current-password"
        autoFocus={focusPassword}
        isRequired
        size="sm"
        radius="md"
        variant="flat"
      />
      <Button
        type="submit"
        color="primary"
        radius="md"
        size="md"
        isLoading={submitting || isAccepting}
        isDisabled={!values["password"]}
      >
        {submitting
          ? inviteT()("form.signingIn")
          : isAccepting
            ? inviteT()("form.joining")
            : inviteT()("form.signInAndJoin")}
      </Button>
    </form>
  );
}

// ─── Shared sub-components ───────────────────────────────────────────────────

/* `podHost` is threaded rather than read from a context because this route is
   UNAUTHENTICATED — the invitee has no session yet, so there is no identity to
   show, only which pod is inviting them. That is the one fact that makes an
   invite email distinguishable from a phishing one. */
function Shell({
  children,
  podHost,
}: {
  children: React.ReactNode;
  podHost?: string;
}) {
  return (
    <ReceiverShell podHost={podHost} width="sm">
      <CardBody className="flex flex-col gap-5 p-8">{children}</CardBody>
    </ReceiverShell>
  );
}

function InviteHeader({ preview }: { preview: OpenInvite }) {
  const t = inviteT();
  const owning = isOwnershipSubject(preview);
  const spaces = owning ? null : inviteSpacesLine(preview);
  return (
    <>
      <span
        aria-hidden
        className="glass-icon flex h-12 w-12 items-center justify-center self-start bg-primary/15"
      >
        <UserPlus className="h-5 w-5 text-foreground/85" strokeWidth={2} />
      </span>
      <div className="flex flex-col gap-1.5">
        <h1 className="font-heading type-title font-medium tracking-tight text-foreground">
          {owning ? t("owner.title") : inviteTitle(preview)}
        </h1>
        <p className="type-caption leading-relaxed text-foreground/65">
          {owning
            ? t("owner.line", {
                inviter: preview.inviterName,
                where: podApiHost() ?? t("owner.thisPod"),
              })
            : inviteLine(preview)}
        </p>
        {spaces ? (
          <p className="type-caption leading-relaxed text-foreground/65">
            {spaces}
          </p>
        ) : null}
        <InviteExpiry expiresAt={preview.expiresAt} />
      </div>
    </>
  );
}

/**
 * WHEN — the trust signal this page already fetched and never showed. A
 * genuine invite has a deadline; saying so is part of how it reads as one.
 * The API answers `expired: true` for a past deadline, but a page left open
 * can cross it, so the past tense is rendered too rather than "in 0m".
 */
function InviteExpiry({ expiresAt }: { expiresAt: Date | string }) {
  const parts = inviteExpiryParts(expiresAt);
  if (!parts) return null;
  return (
    <p
      className={`type-meta ${parts.expired ? "text-danger" : "text-foreground/65"}`}
    >
      {parts.before}
      <time dateTime={parts.iso}>{parts.when}</time>
      {parts.after}
    </p>
  );
}

function LoadingBody() {
  return (
    <>
      <div className="h-12 w-12 rounded-xl bg-foreground/[0.06] shimmer-pulse" />
      <div className="flex flex-col gap-2">
        <div className="h-5 w-48 rounded bg-foreground/[0.06] shimmer-pulse" />
        <div className="h-4 w-64 rounded bg-foreground/[0.04] shimmer-pulse" />
      </div>
    </>
  );
}

function ErrorBody({ onRetry }: { onRetry: () => void }) {
  return (
    <>
      <ResourceRowError
        message={inviteT()("state.loadFailed")}
        hint={
          <p className="type-meta text-foreground/65">
            {inviteT()("state.loadFailedHint")}
          </p>
        }
        onRetry={onRetry}
      />
    </>
  );
}

/** A refusal to answer this person, not a pod that did not answer. */
function refusedToAnswer(
  err: { data?: { code?: string } | null } | null
): boolean {
  const code = err?.data?.code;
  return code === "UNAUTHORIZED" || code === "FORBIDDEN";
}

/**
 * The link opens nothing: spent, withdrawn, or never real (the pod does not
 * say which, and neither does this page). Who is signed in decides what they
 * read. A member of this pod is told they are in, on the same screen as after
 * joining: the link they used stays in their mailbox, and they open it again.
 * Anyone else reads that it is no longer valid; signed out, with a way to sign
 * in that says nothing about this invitation or any account.
 *
 * Membership is the pod's answer about the caller, never this browser's
 * memory: a live `pod_members` row, or a seat in a space (someone invited to
 * one space only). A removed person has neither.
 */
function DeadInvite({
  token,
  justJoined,
  onMember,
}: {
  token: string;
  /** Back from the Synap Cloud sign-up this link started. */
  justJoined: boolean;
  onMember: (done: PageState) => void;
}) {
  // undefined: not known yet.
  const [session, setSession] = useState<KratosSession | null | undefined>();
  useEffect(() => {
    let live = true;
    void whoami().then((s) => {
      if (live) setSession(s);
    });
    return () => {
      live = false;
    };
  }, []);

  const email = session?.identity.traits?.email ?? "";
  const kept = session ? recallCloudJoin(token) : null;
  const joined =
    kept && email.toLowerCase() === kept.email.toLowerCase() ? kept : null;
  // Something shared to read makes no member: its own page checks who opens it.
  const landing = joined ? readerLanding(joined) : null;
  useEffect(() => {
    if (landing) window.location.assign(landing);
  }, [landing]);

  const ask = { enabled: Boolean(session) && !landing, retry: 1 };
  const member = trpc.workspaces.isPodMember.useQuery(undefined, ask);
  const spaces = trpc.workspaces.list.useQuery(undefined, ask);
  const seats = spaces.data?.filter(
    (space) => space.accessKind === "member" && space.systemSlug !== "pod-admin"
  );
  const settled = !member.isLoading && !spaces.isLoading;
  const isMember =
    settled && (member.data === true || (seats?.length ?? 0) > 0);

  // The page moves once, on the answer that settles it.
  const told = useRef(false);
  useEffect(() => {
    if (!isMember || told.current) return;
    told.current = true;
    onMember({
      status: "done",
      subject: {
        ...(justJoined && joined
          ? joined
          : {
              type: "pod" as const,
              inviterName: joined?.inviterName ?? "",
              role: "member",
            }),
        spaceNames: seats?.map((space) => space.name) ?? null,
      },
      email,
      signedIn: true,
      ...(justJoined ? { way: "synap_cloud" } : { already: true }),
    });
  }, [isMember, joined, seats, email, justJoined, onMember]);

  if (session === undefined || landing || isMember) return <LoadingBody />;
  if (session === null) return <NotFoundBody signInTo={token} />;
  if (!settled) return <LoadingBody />;
  const unread = [member, spaces].filter(
    (q) => q.isError && !refusedToAnswer(q.error)
  );
  if (unread.length > 0)
    return (
      <ErrorBody onRetry={() => unread.forEach((q) => void q.refetch())} />
    );
  return <NotFoundBody />;
}

function NotFoundBody({ signInTo }: { signInTo?: string }) {
  return (
    <>
      <AlertCircle className="h-10 w-10 text-foreground/30" />
      <div className="flex flex-col gap-1.5">
        <h1 className="font-heading type-title font-medium text-foreground">
          {inviteT()("state.notFound.title")}
        </h1>
        <p className="type-caption text-foreground/65">
          {inviteT()("state.notFound.body")}
        </p>
      </div>
      {signInTo ? (
        <div className="flex flex-col items-start gap-2">
          <p className="type-caption text-foreground/65">
            {inviteT()("state.notFound.haveAccount")}
          </p>
          <Button
            as="a"
            href={signInHref(`/invite/${encodeURIComponent(signInTo)}`)}
            color="primary"
            radius="md"
            size="md"
          >
            {inviteT()("state.notFound.signIn")}
          </Button>
        </div>
      ) : null}
    </>
  );
}

function ExpiredBody() {
  return (
    <>
      <AlertCircle className="h-10 w-10 text-foreground/30" />
      <div className="flex flex-col gap-1.5">
        <h1 className="font-heading type-title font-medium text-foreground">
          {inviteT()("state.expired.title")}
        </h1>
        <p className="type-caption text-foreground/65">
          {inviteT()("state.expired.body")}
        </p>
      </div>
    </>
  );
}

/**
 * Joined (`joinedDoors`). On a phone the mobile app leads (`pairLink`: it
 * opens THIS pod's sign-in with the email filled in; a hint, never a secret),
 * with its install page beside it. The one primary door is "Finish setting
 * up" (`/welcome`: the member's setup, which also holds the company's apps);
 * the mobile install page off a phone and the console follow. Focus moves to
 * the headline so a screen reader hears the outcome.
 */
function DoneBody({
  subject,
  email,
  signedIn,
  way,
  already = false,
}: {
  subject: InviteSubject;
  email: string;
  signedIn: boolean;
  way?: SignInWay;
  already?: boolean;
}) {
  const t = inviteT();
  const onPhone = useIsPhone();
  const host = podApiHost();
  /* The company's apps are NOT drawn here any more: they are step 2 of
     `/welcome` ("The apps your admin trusts"), one place, no duplicate. */
  const doors = joinedDoors({
    podUrl: podUrlOrNull() ?? "",
    email,
    signedIn,
    onPhone,
  });
  const relay = doors.find(
    (d): d is Extract<JoinedDoor, { kind: "relay" }> => d.kind === "relay"
  );
  /* ONE primary door: "Finish setting up". An ownership invite goes to the
     admin's own setup (`/start`), not the member's, so it has none. */
  const finishHref = finishSetupHref({
    ownership: isOwnershipSubject(subject),
    signedIn,
  });
  const phone = doors.find(
    (d): d is Extract<JoinedDoor, { kind: "phone" }> => d.kind === "phone"
  );
  const consoleDoor = doors.find(
    (d): d is Extract<JoinedDoor, { kind: "console" }> => d.kind === "console"
  );
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  // The team's apps: a pod or space join, signed in on the pod (not a read).
  const apps = openableApps(
    useTeamApps(
      signedIn &&
        !isOwnershipSubject(subject) &&
        (subject.type === "pod" || subject.type === "workspace")
    )
  );
  const podDoor = consoleDoor && !consoleDoor.signIn ? consoleDoor.href : null;
  const podFirst = apps.length === 0 && !finishHref;
  // How the person signs in next time; the email is drawn in bold.
  const signInLine = already
    ? t("wrong.signedInAs", { email })
    : t("done.signInAs", {
        where: host ?? t("done.yourSynap"),
        email,
        way: way ?? "none",
      });
  const [signInBefore, signInAfter = ""] = email ? signInLine.split(email) : [];
  return (
    <>
      <CheckCircle2 aria-hidden className="h-10 w-10 text-success" />
      <div className="flex flex-col gap-1.5">
        <h1
          ref={heading}
          tabIndex={-1}
          className="font-heading type-title font-medium text-foreground outline-none"
        >
          {already
            ? t("done.already", { name: host ?? t("owner.thisPod") })
            : isOwnershipSubject(subject)
              ? t("owner.joined", { where: host ?? t("owner.thisPod") })
              : subject.type === "pod"
                ? t("done.in", { name: host ?? t("owner.thisPod") })
                : joinedHeadline(subject, host)}
        </h1>
        <GivenLine subject={subject} />
        {email ? (
          <p className="type-caption leading-relaxed text-foreground/65">
            {signInBefore}
            <span className="font-medium text-foreground/85">{email}</span>
            {signInAfter}
          </p>
        ) : null}
      </div>
      {way === "synap_cloud" ? <LinkCloudStep /> : null}
      {finishHref ? (
        <Button
          as="a"
          href={finishHref}
          color="primary"
          radius="md"
          size="md"
          className="self-start"
        >
          {t("done.finish")}
        </Button>
      ) : null}
      <TeamApps apps={apps} />
      {podDoor ? (
        <Button
          as="a"
          href={podDoor}
          color={podFirst ? "primary" : "default"}
          variant={podFirst ? "solid" : "flat"}
          radius="md"
          size="lg"
          className="min-h-11 w-full sm:w-auto sm:self-start"
        >
          {t("done.openPod", { name: host ?? t("owner.thisPod") })}
        </Button>
      ) : null}
      {relay ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button
            as="a"
            href={relay.href}
            color="default"
            variant="flat"
            radius="md"
            size="md"
          >
            {t("done.open")}
          </Button>
          <ExitLink
            exit={{ href: MOBILE_FALLBACK.href }}
            label={t("done.phoneGet")}
          />
        </div>
      ) : null}
      {phone ? (
        <div className="flex flex-col gap-1">
          <p className="type-meta text-foreground/65">{t("done.phoneHint")}</p>
          <ExitLink exit={phone.exit} label={t("done.phoneGet")} />
        </div>
      ) : null}
      {podUrlOrNull() ? <PodAddress origin={new URL(podUrl()).origin} /> : null}
      {consoleDoor?.signIn ? (
        <a
          href={consoleDoor.href}
          className="inline-flex min-h-10 items-center self-start type-caption text-foreground/70 underline-offset-2 hover:text-foreground hover:underline"
        >
          {t("done.signIn")}
        </a>
      ) : null}
    </>
  );
}

/** What the person was given, in plain words; a pod join with no space says so. */
function GivenLine({ subject }: { subject: InviteSubject }) {
  const line = isOwnershipSubject(subject) ? null : givenSpacesLine(subject);
  if (!line) return null;
  return (
    <p className="type-caption leading-relaxed text-foreground/85">{line}</p>
  );
}

/**
 * The end of a Synap Cloud join (decision 2, 2026-10-23): Synap Cloud records
 * this pod among the person's pods only through the identity-link door, so
 * the Done screen leads with it. `/link-cloud` runs the CP's claim-access
 * hop; Synap Cloud asks once, then brings the person back.
 */
function LinkCloudStep() {
  const cloud = resolveSignInWayLabel("synap_cloud");
  // The pod keeps it when the CP linked the person at the accept
  // (`uiPreferences.cloudLinkRecordedAt`). Unknown (no answer, an error) keeps
  // the button; while it loads the place stays quiet, never shown then removed.
  const prefs = trpc.preferences.get.useQuery(undefined, { retry: false });
  if (prefs.isLoading) return <div aria-hidden className="min-h-24" />;
  const ui = prefs.data?.uiPreferences as
    { cloudLinkRecordedAt?: string } | undefined;
  if (ui?.cloudLinkRecordedAt) return null;
  return (
    <div className="flex flex-col items-start gap-2 rounded-medium p-3 ring-1 ring-inset ring-primary/30">
      <p className="flex items-start gap-2 type-caption leading-relaxed text-foreground/75">
        <Cloud aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
        {inviteT()("form.cloudLast", { cloud })}
      </p>
      <Button
        as="a"
        href="/link-cloud"
        size="sm"
        radius="md"
        color="primary"
        variant="flat"
      >
        {inviteT()("form.cloudLink", { cloud })}
      </Button>
    </div>
  );
}

/**
 * The pod's address, to paste where the mobile app asks for it: an installed
 * one that predates `synap://pair` opens without it, and a phone without the
 * app needs it once installed.
 */
function PodAddress({ origin }: { origin: string }) {
  return (
    <details className="flex flex-col gap-1">
      <summary className="flex min-h-11 cursor-pointer items-center type-meta text-foreground/65">
        {inviteT()("done.address")}
      </summary>
      <p className="type-meta text-foreground/65">
        {inviteT()("form.podAddressAsk")}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <span className="break-all font-mono type-meta leading-5 text-foreground/85">
          {origin}
        </span>
        <CopyButton
          text={origin}
          label={inviteT()("form.copy")}
          variant="light"
          ariaLabel={inviteT()("form.copyAddress")}
        />
      </div>
    </details>
  );
}

function WrongAccountBody({
  inviteEmail,
  signedInAs,
  onSignedOut,
}: {
  inviteEmail: string;
  signedInAs?: string;
  onSignedOut: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const signOut = async () => {
    setBusy(true);
    setError(null);
    try {
      await signOutInPlace();
      onSignedOut();
    } catch {
      setError(inviteT()("wrong.signOutFailed"));
    } finally {
      setBusy(false);
    }
  };
  // The signed-in address is drawn in bold, wherever the language puts it.
  const [signedInBefore = "", signedInAfter = ""] = signedInAs
    ? inviteT()("wrong.signedInAs", { email: signedInAs }).split(signedInAs)
    : [];
  return (
    <>
      <AlertCircle className="h-10 w-10 text-warning" />
      <div className="flex flex-col gap-1.5">
        <h1 className="font-heading type-title font-medium text-foreground">
          {inviteT()("wrong.title", { email: inviteEmail })}
        </h1>
        <p className="type-caption text-foreground/65">
          {signedInAs ? (
            <>
              {signedInBefore}
              <span className="font-medium text-foreground/85">
                {signedInAs}
              </span>
              {signedInAfter}{" "}
            </>
          ) : null}
          {inviteT()("wrong.signOutTo", { email: inviteEmail })}
        </p>
      </div>
      {error ? <ResourceRowError message={error} /> : null}
      <Button
        color="primary"
        radius="md"
        size="md"
        isLoading={busy}
        onPress={() => void signOut()}
      >
        {inviteT()("wrong.signOut")}
      </Button>
    </>
  );
}
