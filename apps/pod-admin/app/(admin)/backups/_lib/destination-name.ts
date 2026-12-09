/**
 * ONE name per backup destination, for every page that names one: Backups
 * (the overview and its grid), Backups › Settings, and Add a destination
 * (W2b). Finding ddf30ca7: the overview called the vault "Off this machine,
 * encrypted" while Settings called it "Synap’s vault".
 *
 * A destination is the host's report (`backups.getPlan` → `base.destinations`,
 * `kind`) or `null` for this server's own disk. `undefined` is "off this
 * machine, but which one is not known" (the plan could not be read): said as
 * such, never guessed.
 *
 * Catalogs (`@synap-core/types/i18n`): English is the source and the type.
 * DRAFT French ("vous"), awaiting the founder's review.
 */
import { createT, type Catalog, type Locale } from "@synap-core/types/i18n";

export const en = {
  server: "This server",
  synap: "Synap’s vault",
  repository: "Your backup repository",
  offsite: "Off this machine",
} as const;

export const fr: Catalog<typeof en> = {
  server: "Ce serveur",
  synap: "Le coffre de Synap",
  repository: "Votre dépôt de sauvegarde",
  offsite: "Hors de cette machine",
};

export const DESTINATION_CATALOGS = { en, fr };

export interface DestinationLike {
  kind: "synap" | "repository";
}

export function destinationNameKey(
  d: DestinationLike | null | undefined
): keyof typeof en {
  if (d === null) return "server";
  if (d === undefined) return "offsite";
  return d.kind === "synap" ? "synap" : "repository";
}

export function destinationName(
  d: DestinationLike | null | undefined,
  locale: Locale = "en"
): string {
  return createT(locale, DESTINATION_CATALOGS)(destinationNameKey(d));
}
