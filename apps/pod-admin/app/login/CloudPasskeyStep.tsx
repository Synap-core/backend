"use client";

/**
 * What `/login` shows to a browser that is already signed in (and not asked
 * to confirm it's them): almost always the end of a Synap Cloud round trip.
 *
 * It asks the pod about this account once (`/api/account-recovery/status`)
 * and, through the one rule `cloudPasskeyOffer`, either goes straight on to
 * where the person was going, or offers ONE calm step: "Add a passkey for
 * this pod" (founder's ask, 17 Dec 2026), with the passkeys card itself and
 * "Not now". The sign-in is seconds old, so Kratos' privileged window is
 * open and adding the passkey needs no second sign-in. "Not now" is
 * remembered for this account on this browser; a passkey added moves on.
 */
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@heroui/react";
import { recoveryApi } from "../../lib/account-recovery";
import { isPasskeySupported } from "../../lib/passkey";
import { useT } from "../../lib/i18n/locale-provider";
import { PasskeysCard } from "../_lib/passkeys/passkeys-card";
import {
  cloudPasskeyOffer,
  readCloudPasskeySkip,
  rememberCloudPasskeySkip,
} from "../_lib/passkeys/cloud-passkey-offer";
import { en, fr } from "../_lib/passkeys/copy";
import { AppOpening } from "../_lib/app-opening/app-opening";
import { SignInCard } from "./sign-in-card";

const CATALOGS = { en, fr };

/** The offer is optional: past this wait the person goes on without it. */
export const OFFER_WAIT_MS = 6_000;

/** This browser's storage, or null where reading it throws (some private modes). */
function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function CloudPasskeyStep({
  returnTo,
  identityId,
}: {
  /** Where the person was going: a same-origin path (`safeReturnTo`). */
  returnTo: string;
  /** The signed-in account, which "Not now" is remembered for. */
  identityId: string;
}) {
  const t = useT(CATALOGS);
  const router = useRouter();
  const [offered, setOffered] = useState(false);

  const goReturn = useCallback(() => {
    router.replace(returnTo);
    router.refresh();
  }, [returnTo, router]);

  useEffect(() => {
    let live = true;
    const patience = setTimeout(() => {
      live = false;
      goReturn();
    }, OFFER_WAIT_MS);
    void recoveryApi
      .status()
      .then((status) => {
        if (!live) return;
        clearTimeout(patience);
        const next = cloudPasskeyOffer({
          status,
          passkeySupported: isPasskeySupported(),
          skipped: readCloudPasskeySkip(browserStorage(), identityId),
        });
        if (next === "offer") setOffered(true);
        else goReturn();
      })
      .catch(() => {
        // The offer is optional: a failed read never holds the person here.
        if (!live) return;
        clearTimeout(patience);
        goReturn();
      });
    return () => {
      live = false;
      clearTimeout(patience);
    };
  }, [goReturn, identityId]);

  const notNow = () => {
    rememberCloudPasskeySkip(browserStorage(), identityId);
    goReturn();
  };

  // Not known yet whether there is anything to ask: no card, the same quiet
  // screen the consent page opens on.
  if (!offered) return <AppOpening />;

  return (
    <SignInCard>
      <div className="flex flex-col gap-4" data-cloud-passkey-step="">
        <div className="flex flex-col gap-1.5">
          <h1 className="font-heading type-title font-medium tracking-tight text-foreground">
            {t("passkeys.cloudStep.title")}
          </h1>
          <p className="type-caption leading-relaxed text-foreground/65">
            {t("passkeys.cloudStep.lead")}
          </p>
        </div>
        <PasskeysCard returnTo={returnTo} onAdded={goReturn} />
        <Button
          variant="light"
          radius="md"
          className="min-h-11 self-start"
          onPress={notNow}
          data-cloud-passkey-skip=""
        >
          {t("passkeys.cloudStep.notNow")}
        </Button>
      </div>
    </SignInCard>
  );
}
