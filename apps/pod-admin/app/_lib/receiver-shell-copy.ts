/** The words of `ReceiverShell`'s header, as catalogs (`@synap-core/types/i18n`). */
import type { Catalog } from "@synap-core/types/i18n";

const en = {
  // The name follows, in its own span.
  signedInAs: "Signed in as",
} as const;

const fr: Catalog<typeof en> = {
  signedInAs: "Connecté en tant que",
};

export const RECEIVER_SHELL_CATALOGS = { en, fr };
