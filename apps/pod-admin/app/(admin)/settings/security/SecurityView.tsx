"use client";

/**
 * Profile and security — your ways to confirm it's you, how you sign in, for
 * THIS pod, and your own display choices (`display-card.tsx`, last). The first
 * two sections (founder, 7 Nov 2026, session 539e519b; finding
 * 020455d5: they were spread over four places under two names):
 *
 *   Ways to confirm it's you (`WaysInSection`, also the onboarding step's
 *   body): how many the person holds out of the two `enforce` keeps, then
 *   each way with its own Add and Remove.
 *     1. Your passkeys — the ONE passkeys card (`app/_lib/passkeys/`). The
 *        invite page's Done screen sends a Synap-Cloud-only joiner here
 *        (`#passkeys`).
 *     2. Phones and computers — Face ID and Touch ID keys, removable here.
 *     3. Authenticator app (`#two-factor`).
 *     4. Recovery codes — the pod-held way back in (shown once, copy or
 *        download); they also confirm it's you.
 *   Signing in:
 *     5. Password — the Kratos settings flow's password group.
 *     6. Your Synap Cloud account — "Link Synap Cloud" (`/link-cloud`), for
 *        a member who joined another way. OMITTED when Cloud sign-in is not
 *        wired here or the owner turned it off.
 *     7. Your sign-ins — your other sessions; "Sign out everywhere else".
 *     8. Synap Cloud — what Cloud may do here (owner only; OMITTED when Cloud
 *        sign-in is not wired on this pod).
 *
 * At the top: the new devices asking to confirm it's you ("Add this
 * device", founder decision of 9 Nov 2026), each with its numbers to pick;
 * a failed read of them is said here, with Try again.
 *
 * Every refusal is shown as what it is: a sign-in that is too old
 * (`reauth_required` → "Sign in again"), a Cloud-only session that may not
 * change credentials (founder decision R1), or a failed read (LoadFailed).
 */

import { useCallback, useEffect, useState } from "react";
import { Button, Chip, Radio, RadioGroup, addToast } from "@heroui/react";
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  Copy,
  Download,
  KeyRound,
  Laptop,
  Lock,
} from "lucide-react";
import {
  CLOUD_TRUST_OPTIONS,
  CREATE_RECOVERY_CODES_LABEL,
  recoveryCodesMark,
  type AccountRecoveryStatus,
  type CloudTrustMode,
  type GeneratedRecoveryCodes,
} from "@synap-core/types/account-recovery";
import { resolveSignInWayLabel } from "@synap-core/types/vocabulary";
import { SectionCard } from "../../components/section-card";
import { StatusPill, type StatusKind } from "../../components/status-pill";
import { invalidateRecoveryCodesState } from "../../components/recovery-codes-nudge";
import { ConfirmModal } from "../../components/confirm-modal";
import {
  createBrowserFlow,
  fetchFlow,
  listOtherSessions,
  revokeOtherSessions,
  submitSelfServiceFlow,
  type KratosFlow,
} from "../../../../lib/kratos-flow";
import {
  recoveryApi,
  recoveryCallDetail,
  recoveryCodesFile,
  type RecoveryCall,
} from "../../../../lib/account-recovery";
import { podUrlOrNull } from "../../../../lib/pod-address";
import { initialFieldValues, KratosFields } from "../../../_lib/kratos-fields";
import { PasskeysCard } from "../../../_lib/passkeys/passkeys-card";
import { CopyButton, errorDetail } from "../../../_lib/copy-button";
import { trpc } from "../../../../lib/trpc";
import { PresenceDeclined } from "../../../_lib/presence/presence-model";
import { useGenerateRecoveryCodes } from "../../../_lib/presence/use-factor-doors";
import { TwoFactorCard } from "./two-factor-card";
import { WaysInHeader } from "../../../_lib/presence/ways-in/ways-in-header";
import { DeviceKeysCard } from "../../../_lib/presence/ways-in/device-keys-card";
import { DeviceLinkRequests } from "../../../_lib/presence/device-link/DeviceLinkRequests";
import { signInHref } from "../../../../lib/sign-in-href";
import { useT } from "../../../../lib/i18n/locale-provider";
import { en as shellEn, fr as shellFr } from "../../components/copy";
import { DisplayCard } from "./display-card";
import { WayForward } from "../../../_lib/presence/way-forward";
import { actionLook } from "../../../_lib/keep-access/quiet-action";
import { TWO_FACTOR_ANCHOR } from "./two-factor-path";
import { ResourceRowError } from "../../components/resource-row";

const SECURITY_PATH = "/settings/security";
const SHELL = { en: shellEn, fr: shellFr };
/** Kratos v1.3.1 `text.NewRecoverySuccessful` (InfoSelfServiceSettingsRecoverySuccessful). */
const KRATOS_RECOVERY_SUCCESSFUL = 1060001;
const PASSWORD_GROUPS = ["password"] as const;
const CLOUD = resolveSignInWayLabel("synap_cloud");

type Load<T> =
  | { kind: "loading" }
  /** `detail` is for "Copy details" only — never shown as the sentence. */
  | { kind: "failed"; detail: string }
  | { kind: "ready"; data: T };

/** The shared mark's tone → this app's status palette (tokens, not colours). */
const TONE_TO_PILL: Record<
  ReturnType<typeof recoveryCodesMark>["tone"],
  StatusKind
> = {
  success: "healthy",
  warning: "stale",
  error: "down",
  neutral: "unknown",
};

export function SecurityView({
  initialFlowId,
  email,
}: {
  initialFlowId: string | null;
  email: string | null;
}) {
  const shell = useT(SHELL);
  const { status, setStatus, loadStatus } =
    useAccountRecoveryStatus(SECURITY_PATH);
  const [recovered, setRecovered] = useState(false);

  const s = status.kind === "ready" ? status.data : null;
  const onRecovered = useCallback(() => setRecovered(true), []);

  return (
    <div className="mx-auto max-w-[760px] px-6 py-10">
      <header className="mb-6 flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="font-heading type-title font-medium tracking-tight text-foreground">
            {shell("settings.page.profile")}
          </h1>
          {s?.session.cloudOnly ? (
            <Chip
              size="sm"
              radius="sm"
              variant="flat"
              startContent={<Cloud className="ml-1 h-3 w-3" />}
            >
              Signed in with Synap Cloud
            </Chip>
          ) : null}
        </div>
        <p className="type-caption text-foreground/60">
          How {email ?? "you"} sign{email ? "s" : ""} in to this pod, and how to
          get back in.
        </p>
      </header>

      <DeviceLinkRequests placement="page" />

      {recovered ? (
        <div
          className="mb-5 flex items-start gap-2 rounded-medium bg-success/10 p-3 type-caption text-foreground/85 ring-1 ring-inset ring-success/30"
          role="status"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />
          <span>{RECOVERED_COPY}</span>
        </div>
      ) : null}

      <div className="flex flex-col gap-10">
        {/* Keyed so a reorder MOVES the sections instead of remounting the flow. */}
        {securitySectionOrder(recovered).map((section) =>
          section === "sign-in" ? (
            <section key="sign-in" className="flex flex-col gap-5">
              <h2 className="type-body font-semibold text-foreground">
                Signing in
              </h2>
              <div id="password" className="scroll-mt-6">
                <PasswordCard
                  initialFlowId={initialFlowId}
                  onRecovered={onRecovered}
                  focus={recovered}
                />
              </div>
              {s && s.cloud.available && s.cloud.trust !== "off" ? (
                <LinkCloudCard />
              ) : null}
              <SignInsCard />
              {s && s.cloud.available ? (
                <CloudTrustCard
                  status={s}
                  onChanged={(next) => setStatus({ kind: "ready", data: next })}
                />
              ) : null}
            </section>
          ) : (
            <WaysInSection
              key="ways-in"
              returnTo={SECURITY_PATH}
              status={status}
              onCodesChanged={loadStatus}
              email={email}
            />
          )
        )}
        <DisplayCard />
      </div>
    </div>
  );
}

// ─── shared bits ─────────────────────────────────────────────────────────

/** Shown when a completed recovery lands here with a privileged session. */
export const RECOVERED_COPY =
  "You're back in. Set a new password within 15 minutes.";

/**
 * Just recovered ⇒ signing in comes first: a new password is the one job
 * left. Otherwise the ways to confirm it's you lead the page.
 */
export function securitySectionOrder(
  recovered: boolean
): Array<"sign-in" | "ways-in"> {
  return recovered ? ["sign-in", "ways-in"] : ["ways-in", "sign-in"];
}

/**
 * The person's account recovery status (`recoveryApi.status`): the recovery
 * codes card and the Cloud cards read it. A 401 sends them to sign in and
 * back to `returnTo`; a failed read is its own state.
 */
export function useAccountRecoveryStatus(returnTo: string) {
  const [status, setStatus] = useState<Load<AccountRecoveryStatus>>({
    kind: "loading",
  });
  const loadStatus = useCallback(async () => {
    setStatus({ kind: "loading" });
    const r = await recoveryApi.status();
    if (!r.ok && r.status === 401) {
      window.location.assign(signInHref(returnTo));
      return;
    }
    setStatus(
      r.ok
        ? { kind: "ready", data: r.data }
        : { kind: "failed", detail: recoveryCallDetail(r) }
    );
  }, [returnTo]);
  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);
  return { status, setStatus, loadStatus };
}

/**
 * "Ways to confirm it's you": the count, then each way with its own Add and
 * Remove. The person's Security page and the onboarding step
 * (`/start/access`) draw this same section; `returnTo` is where a sign-in
 * brings them back, from EVERY card in it (each to its own anchor).
 */
export function WaysInSection({
  returnTo,
  status,
  onCodesChanged,
  email,
  quiet,
  headingLevel,
}: {
  /** Actions drawn flat, not filled (inside "Keep your access"). */
  quiet?: boolean;
  headingLevel?: "h2" | "h3";
  returnTo: string;
  status: Load<AccountRecoveryStatus>;
  onCodesChanged: () => Promise<void>;
  email: string | null;
}) {
  return (
    <section className="flex flex-col gap-5">
      <WaysInHeader headingLevel={headingLevel} />
      <PasskeysCard returnTo={`${returnTo}#passkeys`} quiet={quiet} />
      <DeviceKeysCard />
      <TwoFactorCard
        returnTo={`${returnTo}#${TWO_FACTOR_ANCHOR}`}
        quiet={quiet}
      />
      <RecoveryCodesCard
        returnTo={`${returnTo}#${RECOVERY_CODES_ANCHOR}`}
        status={status}
        onChanged={onCodesChanged}
        email={email}
        quiet={quiet}
      />
    </section>
  );
}

function LoadFailed({
  message,
  detail,
  onRetry,
}: {
  message: string;
  detail?: string | null;
  onRetry: () => void;
}) {
  return (
    <ResourceRowError
      message={message}
      hint={
        detail ? (
          <CopyButton text={detail} label="Copy details" variant="light" />
        ) : undefined
      }
      onRetry={onRetry}
    />
  );
}

type RefusalView = { error: string; detail?: string };

const RECOVERY_CODES_ANCHOR = "recovery-codes";

/** One fixed sentence per refusal code — the pod's own message is detail only. */
function refusalSentence(error: string): string {
  switch (error) {
    case "reauth_required":
      return "This needs a recent sign-in.";
    case "cloud_session_not_allowed":
      return "A Synap Cloud sign-in can't change this.";
    case "forbidden":
      return "Only the pod owner can change this.";
    case "presence_required":
      return "Not changed: new recovery codes need you to confirm it is you, with your passkey, Face ID, your authenticator app or one of your current recovery codes.";
    case "owner_needs_pod_sign_in":
      return "An owner signs in only with Synap Cloud. Each owner needs a password or passkey on this pod before Synap Cloud sign-in can be turned off.";
    default:
      return "Couldn't save that. Try again.";
  }
}

/**
 * A refusal the reader can act on: sign in again, or (Cloud-only) use the
 * pod's own sign-in, then come back to `returnTo`.
 */
function Refusal({
  error,
  detail,
  returnTo,
  podCredential,
}: RefusalView & {
  returnTo: string;
  /** The door only takes a credential presented at the pod (a first factor). */
  podCredential?: boolean;
}) {
  // A Synap Cloud sign-in never confirms these: what works depends on what
  // the person holds, so the way on is chosen from that (`WayForward`).
  if (
    error === "cloud_session_not_allowed" ||
    (error === "reauth_required" && podCredential)
  )
    return <WayForward returnTo={returnTo} />;
  return (
    <div
      className="flex flex-col items-start gap-2 rounded-medium bg-warning/10 p-3 type-caption text-foreground/80 ring-1 ring-inset ring-warning/30"
      role="status"
    >
      <span className="flex items-start gap-2">
        <Lock className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
        {refusalSentence(error)}
      </span>
      <div className="flex flex-wrap gap-2">
        {error === "reauth_required" ? (
          <Button
            as="a"
            href={signInHref(returnTo, { refresh: true })}
            size="sm"
            variant="flat"
            radius="md"
          >
            Sign in again
          </Button>
        ) : null}
        {error !== "reauth_required" && detail ? (
          <CopyButton text={detail} label="Copy details" variant="light" />
        ) : null}
      </div>
    </div>
  );
}

function refusalOf(r: RecoveryCall<unknown>): RefusalView | null {
  return r.ok ? null : { error: r.error, detail: recoveryCallDetail(r) };
}

// ─── 1. Recovery codes ───────────────────────────────────────────────────

function RecoveryCodesCard({
  returnTo,
  status,
  onChanged,
  email,
  quiet,
}: {
  quiet?: boolean;
  /** Where "Sign in again" brings the person back. */
  returnTo: string;
  status: Load<AccountRecoveryStatus>;
  onChanged: () => Promise<void>;
  email: string | null;
}) {
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [refusal, setRefusal] = useState<RefusalView | null>(null);
  const [fresh, setFresh] = useState<GeneratedRecoveryCodes | null>(null);

  const generateCodes = useGenerateRecoveryCodes();
  const utils = trpc.useUtils();
  const me = trpc.users.me.useQuery(undefined, { staleTime: 300_000 });
  const generate = async () => {
    const userId = me.data?.id;
    if (!userId) return;
    setBusy(true);
    setRefusal(null);
    // The confirm closes first: the proof dialog never opens over it.
    setConfirm(false);
    let r: Awaited<ReturnType<typeof recoveryApi.generateCodes>>;
    try {
      r = await generateCodes(userId);
    } catch (err) {
      setBusy(false);
      // Declining the proof changes nothing and says nothing more.
      if (err instanceof PresenceDeclined) return;
      setRefusal({
        error: "presence_required",
        detail: errorDetail(err),
      });
      return;
    }
    setBusy(false);
    if (r.ok) {
      setFresh(r.data);
      // The top bar's ⚠ and the Overview nudge read a cached status, and the
      // count of ways in reads `presence.factors`: codes are one way.
      invalidateRecoveryCodesState();
      void utils.presence.factors.invalidate();
    } else setRefusal(refusalOf(r));
  };

  const codes = status.kind === "ready" ? status.data.recoveryCodes : null;
  const mark = codes ? recoveryCodesMark(codes) : null;

  return (
    <div id={RECOVERY_CODES_ANCHOR}>
      <SectionCard
        title="Recovery codes"
        hint="One-time codes that get you back in without email, Synap Cloud or the server, and confirm it’s you when an approval needs you in person"
        actions={
          mark ? (
            <StatusPill kind={TONE_TO_PILL[mark.tone]} label={mark.label} />
          ) : undefined
        }
      >
        {status.kind === "loading" ? (
          <div className="h-10 rounded-medium bg-foreground/[0.05] shimmer-pulse" />
        ) : status.kind === "failed" ? (
          <LoadFailed
            message="Couldn't load your recovery status."
            detail={status.detail}
            onRetry={() => void onChanged()}
          />
        ) : fresh ? (
          <CodesReveal
            codes={fresh}
            email={email}
            quiet={quiet}
            onDone={() => {
              setFresh(null);
              void onChanged();
            }}
          />
        ) : (
          <div className="flex flex-col items-start gap-3">
            {refusal ? (
              <Refusal {...refusal} returnTo={returnTo} podCredential />
            ) : null}
            {codes?.set ? (
              <Button
                size="sm"
                variant="flat"
                radius="md"
                isLoading={busy}
                onPress={() => setConfirm(true)}
              >
                {CREATE_RECOVERY_CODES_LABEL}
              </Button>
            ) : (
              <Button
                {...actionLook(quiet)}
                radius="md"
                size="md"
                startContent={<KeyRound className="h-4 w-4" />}
                isLoading={busy}
                onPress={() => void generate()}
              >
                {CREATE_RECOVERY_CODES_LABEL}
              </Button>
            )}
          </div>
        )}
      </SectionCard>
      <ConfirmModal
        isOpen={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={() => void generate()}
        title="Create new recovery codes?"
        consequence={
          <p>
            Your current codes stop working right away. Save the new ones before
            you leave this page.
          </p>
        }
        confirmLabel={CREATE_RECOVERY_CODES_LABEL}
        isPending={busy}
      />
    </div>
  );
}

function CodesReveal({
  codes,
  email,
  onDone,
  quiet,
}: {
  quiet?: boolean;
  codes: GeneratedRecoveryCodes;
  email: string | null;
  onDone: () => void;
}) {
  const file = recoveryCodesFile({
    codes: codes.codes,
    podUrl: podUrlOrNull() ?? window.location.origin,
    email,
    createdAt: codes.createdAt,
  });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(codes.codes.join("\n"));
      addToast({ title: "Codes copied", color: "default" });
    } catch {
      addToast({
        title: "Couldn't copy — select them instead",
        color: "danger",
      });
    }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([file], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "synap-pod-recovery-codes.txt";
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="flex flex-col gap-3">
      <p className="flex items-start gap-2 type-meta text-foreground/70">
        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
        Shown once. Keep them somewhere other than this device — each works one
        time.
      </p>
      <ol className="grid grid-cols-1 gap-x-6 gap-y-1.5 rounded-medium bg-foreground/[0.04] p-4 font-mono type-caption text-foreground sm:grid-cols-2">
        {codes.codes.map((c) => (
          <li key={c} className="select-all tracking-wide">
            {c}
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="flat"
          radius="md"
          startContent={<Copy className="h-3.5 w-3.5" />}
          onPress={() => void copy()}
        >
          Copy
        </Button>
        <Button
          size="sm"
          variant="flat"
          radius="md"
          startContent={<Download className="h-3.5 w-3.5" />}
          onPress={download}
        >
          Download
        </Button>
        <Button
          size="sm"
          {...actionLook(quiet)}
          radius="md"
          className="ml-auto"
          onPress={onDone}
        >
          I&apos;ve saved them
        </Button>
      </div>
    </div>
  );
}

// ─── 2. Password ─────────────────────────────────────────────────────────

type FlowLoad =
  | { kind: "loading" }
  | { kind: "failed"; detail: string }
  | { kind: "ready"; flow: KratosFlow };

function PasswordCard({
  initialFlowId,
  onRecovered,
  focus,
}: {
  initialFlowId: string | null;
  onRecovered: () => void;
  /** Focus the new-password input (just recovered). */
  focus: boolean;
}) {
  const [load, setLoad] = useState<FlowLoad>({ kind: "loading" });
  const [values, setValues] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsReauth, setNeedsReauth] = useState(false);

  const show = useCallback((flow: KratosFlow) => {
    setLoad({ kind: "ready", flow });
    setValues(initialFieldValues(flow, PASSWORD_GROUPS));
    const errors = (flow.ui.messages ?? [])
      .filter((m) => m.type === "error")
      .map((m) => m.text);
    setError(errors.length ? errors.join(" ") : null);
  }, []);

  const start = useCallback(async () => {
    setLoad({ kind: "loading" });
    try {
      if (initialFlowId) {
        const flow = await fetchFlow("settings", initialFlowId);
        if (
          (flow.ui.messages ?? []).some(
            (m) => m.id === KRATOS_RECOVERY_SUCCESSFUL
          )
        )
          onRecovered();
        show(flow);
        return;
      }
      const r = await createBrowserFlow("settings");
      if ("flow" in r) show(r.flow);
      else window.location.assign(signInHref(SECURITY_PATH));
    } catch (err) {
      setLoad({ kind: "failed", detail: errorDetail(err) });
    }
  }, [initialFlowId, onRecovered, show]);

  useEffect(() => {
    void start();
  }, [start]);

  const submit = async (body: Record<string, string>) => {
    if (load.kind !== "ready") return;
    setSubmitting(true);
    setError(null);
    setNeedsReauth(false);
    try {
      const r = await submitSelfServiceFlow(load.flow, body);
      if (r.kind === "refresh_required") setNeedsReauth(true);
      else if (r.kind === "flow") {
        show(r.flow);
        if (r.flow.state === "success") {
          setValues((prev) => ({ ...prev, password: "" }));
          addToast({ title: "Password saved", color: "default" });
        }
      } else if (r.kind === "redirect") window.location.assign(r.to);
      else if (r.kind === "error")
        setError("Couldn't save the password. Try again.");
    } catch {
      setError("Couldn't reach this pod. Your password was not changed.");
    } finally {
      setSubmitting(false);
    }
  };

  const hasPasswordNode =
    load.kind === "ready" &&
    load.flow.ui.nodes.some((n) => n.group === "password");

  return (
    <SectionCard title="Password" hint="Your password for this pod">
      {load.kind === "loading" ? (
        <div className="h-24 rounded-medium bg-foreground/[0.05] shimmer-pulse" />
      ) : load.kind === "failed" ? (
        <LoadFailed
          message="Couldn't load password settings."
          detail={load.detail}
          onRetry={() => void start()}
        />
      ) : !hasPasswordNode ? (
        <p className="type-meta text-foreground/65">
          Passwords aren&apos;t enabled on this pod.
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {needsReauth ? (
            <Refusal error="reauth_required" returnTo={SECURITY_PATH} />
          ) : null}
          <KratosFields
            flow={load.flow}
            groups={PASSWORD_GROUPS}
            values={values}
            setValues={setValues}
            onSubmit={(b) => void submit(b)}
            submitting={submitting}
            submitLabel="Save password"
            error={error}
            autoFocusFirst={focus}
          />
        </div>
      )}
    </SectionCard>
  );
}

// ─── 4. Sign-ins ─────────────────────────────────────────────────────────

/**
 * Link this pod account to a Synap Cloud account: then the person can sign in
 * here with Synap Cloud, and the pod shows in their Synap account. The work is
 * on `/link-cloud` (Synap Cloud asks, this pod's identity-link door binds);
 * linking an account already linked to the same one changes nothing.
 */
function LinkCloudCard() {
  return (
    <SectionCard
      title={`Your ${CLOUD} account`}
      hint={`Sign in here with ${CLOUD}, and see this pod in your ${CLOUD} account`}
    >
      <Button
        as="a"
        href="/link-cloud"
        size="sm"
        radius="md"
        variant="flat"
        startContent={<Cloud className="h-3.5 w-3.5" />}
        className="self-start"
      >
        Link {CLOUD}
      </Button>
    </SectionCard>
  );
}

function SignInsCard() {
  const [load, setLoad] = useState<Load<number>>({ kind: "loading" });
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    setLoad({ kind: "loading" });
    try {
      setLoad({ kind: "ready", data: (await listOtherSessions()).length });
    } catch (err) {
      setLoad({ kind: "failed", detail: errorDetail(err) });
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const signOutOthers = async () => {
    setBusy(true);
    try {
      const n = await revokeOtherSessions();
      addToast({
        title:
          n === 1
            ? "Signed out 1 other sign-in"
            : `Signed out ${n} other sign-ins`,
        color: "default",
      });
      await refresh();
    } catch (err) {
      // The sentence only; the detail is for the console, not the toast.
      console.warn(
        "[security] sign out everywhere else failed:",
        errorDetail(err)
      );
      addToast({
        title: "Couldn't sign out everywhere else. Try again.",
        color: "danger",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <SectionCard
      title="Your sign-ins"
      hint="Browsers and apps signed in to your account"
    >
      {load.kind === "loading" ? (
        <div className="h-10 rounded-medium bg-foreground/[0.05] shimmer-pulse" />
      ) : load.kind === "failed" ? (
        <LoadFailed
          message="Couldn't list your sign-ins."
          detail={load.detail}
          onRetry={() => void refresh()}
        />
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Laptop className="h-4 w-4 text-foreground/50" />
          <span className="flex-1 type-caption text-foreground/80">
            {load.data === 0
              ? "Only here"
              : `Here and ${load.data} other sign-in${load.data === 1 ? "" : "s"}`}
          </span>
          {load.data > 0 ? (
            <Button
              size="sm"
              variant="flat"
              radius="md"
              isLoading={busy}
              onPress={() => void signOutOthers()}
            >
              Sign out everywhere else
            </Button>
          ) : null}
        </div>
      )}
    </SectionCard>
  );
}

// ─── 5. Synap Cloud trust ────────────────────────────────────────────────

function CloudTrustCard({
  status,
  onChanged,
}: {
  status: AccountRecoveryStatus;
  onChanged: (next: AccountRecoveryStatus) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<RefusalView | null>(null);
  const current = status.cloud.trust;
  const currentOption = CLOUD_TRUST_OPTIONS.find((o) => o.mode === current)!;

  const change = async (mode: CloudTrustMode) => {
    if (mode === current) return;
    setBusy(true);
    setRefusal(null);
    const r = await recoveryApi.setCloudTrust(mode);
    setBusy(false);
    if (r.ok) {
      onChanged(r.data);
      addToast({ title: "Synap Cloud access updated", color: "default" });
    } else setRefusal(refusalOf(r));
  };

  return (
    <SectionCard
      title="Synap Cloud"
      hint="What Synap Cloud may do on this pod"
      actions={
        <StatusPill
          kind={
            current === "sign_in_recovery"
              ? "stale"
              : current === "off"
                ? "unknown"
                : "healthy"
          }
          label={currentOption.label}
        />
      }
    >
      {status.cloud.canEdit ? (
        <div className="flex flex-col gap-3">
          {refusal ? <Refusal {...refusal} returnTo={SECURITY_PATH} /> : null}
          <RadioGroup
            aria-label="Synap Cloud access"
            value={current}
            isDisabled={busy}
            onValueChange={(v) => void change(v as CloudTrustMode)}
          >
            {CLOUD_TRUST_OPTIONS.map((o) => (
              <Radio key={o.mode} value={o.mode} description={o.detail}>
                {o.label}
              </Radio>
            ))}
          </RadioGroup>
        </div>
      ) : (
        <p className="type-meta text-foreground/65">
          {currentOption.detail} Only the pod owner can change this.
        </p>
      )}
    </SectionCard>
  );
}
