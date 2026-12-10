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

/**
 * A place the host reports (`synap` / `repository`, named here), or one a pod
 * admin added (`s3` / `rest`, W2b): its name is the one they gave in the add
 * flow's step 2, shown as typed (content, never translated).
 */
export type DestinationLike =
  { kind: "synap" | "repository" } | { kind: "s3" | "rest"; name: string };

export function destinationNameKey(
  d: { kind: "synap" | "repository" } | null | undefined
): keyof typeof en {
  if (d === null) return "server";
  if (d === undefined) return "offsite";
  return d.kind === "synap" ? "synap" : "repository";
}

export function destinationName(
  d: DestinationLike | null | undefined,
  locale: Locale = "en"
): string {
  const t = createT(locale, DESTINATION_CATALOGS);
  if (d === null || d === undefined) return t(destinationNameKey(d));
  if (d.kind === "synap" || d.kind === "repository")
    return t(destinationNameKey({ kind: d.kind }));
  return "name" in d ? d.name : t("offsite");
}
