"use client";

/**
 * What a person sees when the pod refuses for want of a credential presented
 * AT the pod (`STEP_UP_REQUIRED` on the first-factor doors; a Synap Cloud
 * sign-in never counts): one true sentence and ONE action that works for THIS
 * person, from what they hold. Tripwire `__tripwires__/one-way-forward.test.ts`
 * makes every reader of that refusal render this.
 */
import { Button } from "@heroui/react";
import { Lock } from "lucide-react";
import { trpc } from "../../../lib/trpc";
import { useT } from "../../../lib/i18n/locale-provider";
import { signInHref } from "../../../lib/sign-in-href";
import { PASSKEYS_PATH } from "../../(admin)/settings/security/passkeys-path";
import { en, fr } from "./way-forward-copy";
import { wayForward, type WayForward } from "./way-forward-model";

const CATALOGS = { en, fr };

const SIGN_IN_KEY = {
  passkey: "wf.signIn.passkey",
  password: "wf.signIn.password",
  either: "wf.signIn.either",
  "password-or-code": "wf.signIn.passwordOrCode",
} as const;

export function WayForwardView({
  way,
  returnTo,
  onRetry,
}: {
  way: WayForward;
  returnTo: string;
  onRetry?: () => void;
}) {
  const t = useT(CATALOGS);
  const podSignIn = signInHref(returnTo, { refresh: true, credential: "pod" });
  return (
    <div
      className="flex flex-col items-start gap-2 rounded-medium bg-warning/10 p-3 type-caption text-foreground/80 ring-1 ring-inset ring-warning/30"
      role="status"
    >
      <span className="flex items-start gap-2">
        <Lock className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
        {way.kind === "sign-in"
          ? t(SIGN_IN_KEY[way.via])
          : way.kind === "add-passkey"
            ? t("wf.addPasskey")
            : t("wf.unreadable")}
      </span>
      <div className="flex flex-wrap gap-2">
        {way.kind === "sign-in" ? (
          <Button as="a" href={podSignIn} size="sm" color="primary" radius="md">
            {t("wf.signIn.action")}
          </Button>
        ) : way.kind === "add-passkey" ? (
          <Button
            as="a"
            href={PASSKEYS_PATH}
            size="sm"
            color="primary"
            radius="md"
          >
            {t("wf.addPasskey.action")}
          </Button>
        ) : (
          <>
            {onRetry ? (
              <Button size="sm" color="primary" radius="md" onPress={onRetry}>
                {t("wf.unreadable.retry")}
              </Button>
            ) : null}
            <Button
              as="a"
              href={podSignIn}
              size="sm"
              variant="flat"
              radius="md"
            >
              {t("wf.unreadable.signIn")}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Reads what the person holds (`presence.factors`, the key the other cards
 * share) and draws the way on. `recovering`: a lost factor is being reset, so
 * the pod's own password or email code is the way, never a passkey.
 */
export function WayForward({
  returnTo,
  recovering,
}: {
  /** Where the pod sign-in brings the person back. */
  returnTo: string;
  recovering?: boolean;
}) {
  const t = useT(CATALOGS);
  const factors = trpc.presence.factors.useQuery(undefined, {
    retry: false,
    staleTime: 60_000,
  });
  if (factors.isLoading && !recovering) {
    return (
      <p role="status" className="type-meta text-foreground/65">
        {t("wf.loading")}
      </p>
    );
  }
  const way = wayForward(
    factors.data
      ? {
          passkeys: factors.data.passkeys,
          hasPassword: factors.data.hasPassword,
        }
      : null,
    { recovering }
  );
  return (
    <WayForwardView
      way={way}
      returnTo={returnTo}
      onRetry={() => void factors.refetch()}
    />
  );
}
