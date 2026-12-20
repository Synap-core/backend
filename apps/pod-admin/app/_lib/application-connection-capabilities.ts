/**
 * The words for the generic pod-side application connection capabilities
 * (an issuer/app admission boundary; never membership or data permissions),
 * from the app catalog (en + fr, `copy.ts`). A scope with no catalog word is
 * humanized by the vocabulary door, never shown raw (P2 slice 8: the old
 * fallback printed "Additional: auth:exchange-user").
 */
import { humanizeToken } from "@synap-core/types/vocabulary";
import { appT } from "./copy";

const CAPABILITY_KEYS = {
  "auth:exchange-user": "appCap.exchangeUser",
  "identity:link-user": "appCap.linkUser",
} as const;

export function applicationConnectionCapabilities(
  scopes: readonly string[]
): string {
  const t = appT();
  const labels = scopes.map((scope) => {
    const key = CAPABILITY_KEYS[scope as keyof typeof CAPABILITY_KEYS];
    return key
      ? t(key)
      : t("appCap.other", { what: humanizeToken(scope.replace(/[:/]/g, " ")) });
  });
  return labels.join(" · ") || t("appCap.none");
}
