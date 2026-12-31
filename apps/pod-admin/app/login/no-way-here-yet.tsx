"use client";

/**
 * Signed in with Synap Cloud and holding nothing of this pod's: what to do
 * before the pod can confirm it is them. Its words are the passkey catalog's.
 */
import { useT } from "../../lib/i18n/locale-provider";
import { en, fr } from "../_lib/passkeys/copy";
import { PASSKEYS_PATH } from "../(admin)/settings/security/passkeys-path";

const CATALOGS = { en, fr };

export function NoWayHereYet() {
  const t = useT(CATALOGS);
  return (
    <p className="type-meta text-foreground/65">
      {t("passkeys.noneHereYet")}{" "}
      <a
        href={PASSKEYS_PATH}
        className="rounded-sm underline underline-offset-4 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        {t("passkeys.add")}
      </a>
    </p>
  );
}
