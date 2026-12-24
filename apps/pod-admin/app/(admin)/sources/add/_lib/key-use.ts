/**
 * What saving a key did to the tools that use the service, in one plain line
 * (`capabilities.credentials.add` answers `keyUse`; see
 * `services/capabilities/repoint-stale-key.ts`). Null when nothing changed:
 * the person moves on without a note. Words: {@link KEY_USE_CATALOGS}.
 */
import type { Catalog } from "@synap-core/types/i18n";

export interface KeyUse {
  repointed: string[];
  proposed: { toolId: string; proposalId: string }[];
  keptFixedKey: string[];
  failed: { toolId: string; reason: string }[];
}

export type KeyUseLine = "repointed" | "proposed" | "failed";

/** A failure is said first: it is the only one that asks for something. */
export function keyUseLine(use: KeyUse | null | undefined): KeyUseLine | null {
  if (!use) return null;
  if (use.failed.length > 0) return "failed";
  if (use.repointed.length > 0) return "repointed";
  if (use.proposed.length > 0) return "proposed";
  return null;
}

export const en = {
  "keyUse.repointed":
    "{service} now uses this key. It asks for your approval before its next run.",
  "keyUse.proposed": "{service} will use this key once you approve the change.",
  "keyUse.failed":
    "The key is saved, but {service} could not be switched to it. Choose it in the service’s settings.",
  "keyUse.continue": "Continue",
};

export const fr: Catalog<typeof en> = {
  "keyUse.repointed":
    "{service} utilise désormais cette clé. Il demande votre accord avant sa prochaine exécution.",
  "keyUse.proposed":
    "{service} utilisera cette clé une fois que vous aurez approuvé le changement.",
  "keyUse.failed":
    "La clé est enregistrée, mais {service} n’a pas pu être basculé dessus. Choisissez-la dans les réglages du service.",
  "keyUse.continue": "Continuer",
};

export const KEY_USE_CATALOGS = { en, fr };
