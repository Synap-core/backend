import { ambientCatalogLocale, createT } from "@synap-core/types/i18n";
import { en, fr } from "./copy";

/**
 * What a pod invite gives, said BEFORE it is sent. The names are the pod's own
 * answer (`workspaces.podInviteSpaces`), the list the accept seats people from.
 */
export function podInviteSentence(spaceNames: readonly string[]): string {
  const t = createT(ambientCatalogLocale(), { en, fr });
  return spaceNames.length > 0
    ? t("add.pod.gives", { spaces: spaceNames.join(", ") })
    : t("add.pod.givesNone");
}
