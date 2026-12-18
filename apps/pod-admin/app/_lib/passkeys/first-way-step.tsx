"use client";

/**
 * "Add a passkey to approve": the passkeys card, inline, on a page whose
 * approval the pod will refuse until the person holds a way to confirm it's
 * them (`approvalNeedsFirstWay`). `/device` shows it above Approve, so the
 * person adds the passkey without leaving for the passkeys page in a new
 * tab, and the request's 10-minute code survives the detour (investigation
 * R1: three codes expired on that detour).
 */
import { useT } from "../../../lib/i18n/locale-provider";
import { PasskeysCard } from "./passkeys-card";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

export function FirstWayPasskeyStep({
  returnTo,
  onAdded,
}: {
  /** This page (with its code): where a sign-in the card asks for returns. */
  returnTo: string;
  onAdded: () => void;
}) {
  const t = useT(CATALOGS);
  return (
    <div
      className="flex flex-col gap-3 rounded-lg bg-warning/[0.06] p-3.5 ring-1 ring-inset ring-warning/25"
      role="status"
    >
      <div className="flex flex-col gap-1">
        <p className="text-small font-medium text-foreground">
          {t("passkeys.firstWay.title")}
        </p>
        <p className="text-small text-foreground/70">
          {t("passkeys.firstWay.lead")}
        </p>
      </div>
      <PasskeysCard returnTo={returnTo} onAdded={onAdded} />
    </div>
  );
}
